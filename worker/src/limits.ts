import rawLimitsJson from '../../ai-limits.json';
import {
  checkAiBudget,
  emptyBucket,
  estimateCallCostUsd,
  extractTokenUsage,
  normalizeLimitsConfig,
  utcDayKey,
  utcMonthKey,
  type AiEndpointKind,
  type AiLimitsConfig,
  type UsageBucket,
} from '../../shared/aiLimits.ts';
import type { Env, UsageRow } from './types.ts';

export function resolveWorkerLimits(env: Env): AiLimitsConfig {
  const base = normalizeLimitsConfig(rawLimitsJson as Partial<AiLimitsConfig>);
  const disabled = String(env.AI_DISABLED ?? '').toLowerCase() === 'true';
  const parseOverride = (raw: string | undefined, fallback: number): number => {
    if (raw === undefined || raw.trim() === '') return fallback;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  return {
    ...base,
    enabled: !disabled && base.enabled,
    maxNewUsersPerDay: Math.max(
      1,
      Math.min(50, parseOverride(env.MAX_NEW_USERS_PER_DAY, base.maxNewUsersPerDay))
    ),
    maxRequestsPerBurstWindow: parseOverride(
      env.AI_RATE_LIMIT_PER_10M,
      base.maxRequestsPerBurstWindow
    ),
    perDay: {
      ...base.perDay,
      totalRequests: parseOverride(env.AI_MAX_DAILY_REQUESTS, base.perDay.totalRequests),
    },
    perMonth: {
      ...base.perMonth,
      totalRequests: parseOverride(env.AI_MAX_MONTHLY_REQUESTS, base.perMonth.totalRequests),
      estimatedCostUsd: parseOverride(env.AI_MAX_MONTHLY_COST_USD, base.perMonth.estimatedCostUsd),
    },
  };
}

export async function getD1UsageBucket(db: D1Database, periodKey: string): Promise<UsageBucket> {
  const row = await db
    .prepare(
      `SELECT total_requests, enrich_requests, tts_requests, explain_requests,
              input_tokens, output_tokens, estimated_cost_usd
       FROM ai_usage WHERE period_key = ?`
    )
    .bind(periodKey)
    .first<UsageRow>();
  if (!row) return emptyBucket();
  return {
    totalRequests: row.total_requests,
    enrichRequests: row.enrich_requests,
    ttsRequests: row.tts_requests,
    explainRequests: row.explain_requests,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    estimatedCostUsd: row.estimated_cost_usd,
  };
}

export async function checkWorkerAiBudget(
  env: Env,
  limits: AiLimitsConfig,
  kind: AiEndpointKind
): Promise<{ allowed: boolean; reason?: string }> {
  const now = new Date();
  const dayKey = utcDayKey(now);
  const monthKey = utcMonthKey(now);
  const [day, month] = await Promise.all([
    getD1UsageBucket(env.DB, `day:${dayKey}`),
    getD1UsageBucket(env.DB, `month:${monthKey}`),
  ]);
  return checkAiBudget(
    limits,
    { dayKey, monthKey, day, month, recentTimestamps: [] },
    kind,
    now.getTime()
  );
}

export async function recordWorkerAiUsage(
  env: Env,
  limits: AiLimitsConfig,
  kind: AiEndpointKind,
  apiResponse: unknown
): Promise<void> {
  const { inputTokens, outputTokens } = extractTokenUsage(apiResponse);
  const costUsd = estimateCallCostUsd(limits, kind, inputTokens, outputTokens);
  const now = new Date();
  const dayKey = `day:${utcDayKey(now)}`;
  const monthKey = `month:${utcMonthKey(now)}`;
  const updatedAt = now.toISOString();
  const e = kind === 'enrich' ? 1 : 0;
  const t = kind === 'tts' ? 1 : 0;
  const x = kind === 'explain' ? 1 : 0;

  const sql = `
    INSERT INTO ai_usage (
      period_key, total_requests, enrich_requests, tts_requests, explain_requests,
      input_tokens, output_tokens, estimated_cost_usd, updated_at
    ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(period_key) DO UPDATE SET
      total_requests = total_requests + 1,
      enrich_requests = enrich_requests + excluded.enrich_requests,
      tts_requests = tts_requests + excluded.tts_requests,
      explain_requests = explain_requests + excluded.explain_requests,
      input_tokens = input_tokens + excluded.input_tokens,
      output_tokens = output_tokens + excluded.output_tokens,
      estimated_cost_usd = ROUND(estimated_cost_usd + excluded.estimated_cost_usd, 6),
      updated_at = excluded.updated_at
  `;

  await env.DB.batch([
    env.DB.prepare(sql).bind(dayKey, e, t, x, inputTokens, outputTokens, costUsd, updatedAt),
    env.DB.prepare(sql).bind(monthKey, e, t, x, inputTokens, outputTokens, costUsd, updatedAt),
  ]);
}

export async function checkAiRateLimit(
  env: Env,
  clientIp: string,
  limits: AiLimitsConfig
): Promise<boolean> {
  const maxPerWindow = Math.max(1, limits.maxRequestsPerBurstWindow);
  const windowMs = limits.burstWindowMinutes * 60 * 1000;
  const now = Date.now();
  const bucketKey = `ai:${clientIp.slice(0, 64)}`;

  const existing = await env.DB.prepare(
    'SELECT count, window_start FROM rate_limits WHERE bucket_key = ?'
  )
    .bind(bucketKey)
    .first<{ count: number; window_start: number }>();

  if (!existing || now - existing.window_start >= windowMs) {
    await env.DB.prepare(
      'INSERT INTO rate_limits (bucket_key, count, window_start) VALUES (?, 1, ?) ON CONFLICT(bucket_key) DO UPDATE SET count = 1, window_start = excluded.window_start'
    )
      .bind(bucketKey, now)
      .run();
    return true;
  }

  if (existing.count >= maxPerWindow) return false;
  await env.DB.prepare('UPDATE rate_limits SET count = count + 1 WHERE bucket_key = ?')
    .bind(bucketKey)
    .run();
  return true;
}
