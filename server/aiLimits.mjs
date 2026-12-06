import fs from 'node:fs';
import path from 'node:path';

function posNum(val, fallback) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * Loads AI usage limits from ai-limits.json (config file, not UI-editable),
 * with optional environment variable overrides for server deployments.
 */
export function loadServerAiLimits(rootDir) {
  let fileCfg = {};
  const cfgPath = path.join(rootDir, 'ai-limits.json');
  if (fs.existsSync(cfgPath)) {
    try {
      fileCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    } catch (err) {
      console.error('[wordbook-server] Failed to parse ai-limits.json, using safe defaults:', err.message);
    }
  }

  const perDay = fileCfg.perDay || {};
  const perMonth = fileCfg.perMonth || {};
  const pricing = fileCfg.pricingUsdPer1M || {};

  const envDisabled = String(process.env.AI_DISABLED || '').toLowerCase() === 'true';

  return {
    enabled: !envDisabled && fileCfg.enabled !== false,
    maxNewUsersPerDay: Math.max(
      1,
      Math.min(50, posNum(process.env.MAX_NEW_USERS_PER_DAY ?? fileCfg.maxNewUsersPerDay, 3))
    ),
    burstWindowMinutes: Math.max(1, posNum(fileCfg.burstWindowMinutes, 10)),
    maxRequestsPerBurstWindow: posNum(
      process.env.AI_RATE_LIMIT_PER_10M ?? fileCfg.maxRequestsPerBurstWindow,
      20
    ),
    perDay: {
      totalRequests: posNum(process.env.AI_MAX_DAILY_REQUESTS ?? perDay.totalRequests, 60),
      enrichRequests: posNum(perDay.enrichRequests, 25),
      ttsRequests: posNum(perDay.ttsRequests, 30),
      explainRequests: posNum(perDay.explainRequests, 20),
      estimatedTokens: posNum(perDay.estimatedTokens, 120000),
    },
    perMonth: {
      totalRequests: posNum(process.env.AI_MAX_MONTHLY_REQUESTS ?? perMonth.totalRequests, 600),
      estimatedTokens: posNum(perMonth.estimatedTokens, 1000000),
      estimatedCostUsd: posNum(
        process.env.AI_MAX_MONTHLY_COST_USD ?? perMonth.estimatedCostUsd,
        2.0
      ),
    },
    pricingUsdPer1M: {
      inputTokens: posNum(pricing.inputTokens, 0.25),
      outputTokens: posNum(pricing.outputTokens, 1.5),
      ttsRequestFlatUsd: posNum(pricing.ttsRequestFlatUsd, 0.002),
    },
  };
}

function emptyBucket() {
  return {
    totalRequests: 0,
    enrichRequests: 0,
    ttsRequests: 0,
    explainRequests: 0,
    inputTokens: 0,
    outputTokens: 0,
    estimatedCostUsd: 0,
  };
}

function getBucket(db, periodKey) {
  const row = db
    .prepare(
      `SELECT total_requests, enrich_requests, tts_requests, explain_requests,
              input_tokens, output_tokens, estimated_cost_usd
       FROM ai_usage WHERE period_key = ?`
    )
    .get(periodKey);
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

export function getServerUsageSummary(db, limits, now = new Date()) {
  const dayKey = `day:${now.toISOString().slice(0, 10)}`;
  const monthKey = `month:${now.toISOString().slice(0, 7)}`;
  return {
    dayKey: now.toISOString().slice(0, 10),
    monthKey: now.toISOString().slice(0, 7),
    day: getBucket(db, dayKey),
    month: getBucket(db, monthKey),
    limits: {
      enabled: limits.enabled,
      burstWindowMinutes: limits.burstWindowMinutes,
      maxRequestsPerBurstWindow: limits.maxRequestsPerBurstWindow,
      perDay: limits.perDay,
      perMonth: limits.perMonth,
    },
  };
}

export function checkServerAiBudget(db, limits, kind, recentTimestamps, now = new Date()) {
  if (!limits.enabled) {
    return { allowed: false, reason: 'Gemini AI calls are disabled in ai-limits.json.' };
  }

  const nowMs = now.getTime();
  const windowMs = limits.burstWindowMinutes * 60 * 1000;
  const recent = recentTimestamps.filter((ts) => nowMs - ts < windowMs);
  if (recent.length >= limits.maxRequestsPerBurstWindow) {
    return {
      allowed: false,
      reason: `Short-term Gemini safety limit reached (${limits.maxRequestsPerBurstWindow} calls per ${limits.burstWindowMinutes} min).`,
    };
  }

  const summary = getServerUsageSummary(db, limits, now);
  const { day, month } = summary;

  if (day.totalRequests >= limits.perDay.totalRequests) {
    return {
      allowed: false,
      reason: `Daily Gemini request limit reached (${day.totalRequests}/${limits.perDay.totalRequests}). Update ai-limits.json to raise it.`,
    };
  }

  const perKind = {
    enrich: [day.enrichRequests, limits.perDay.enrichRequests, 'word auto-fill'],
    tts: [day.ttsRequests, limits.perDay.ttsRequests, 'neural voice TTS'],
    explain: [day.explainRequests, limits.perDay.explainRequests, 'Explain voice check'],
  };
  const [used, max, label] = perKind[kind];
  if (used >= max) {
    return {
      allowed: false,
      reason: `Daily ${label} limit reached (${used}/${max}). Update ai-limits.json to adjust.`,
    };
  }

  if (day.inputTokens + day.outputTokens >= limits.perDay.estimatedTokens) {
    return { allowed: false, reason: 'Daily Gemini token limit reached.' };
  }

  if (month.totalRequests >= limits.perMonth.totalRequests) {
    return {
      allowed: false,
      reason: `Monthly Gemini request limit reached (${month.totalRequests}/${limits.perMonth.totalRequests}).`,
    };
  }

  if (month.inputTokens + month.outputTokens >= limits.perMonth.estimatedTokens) {
    return { allowed: false, reason: 'Monthly Gemini token limit reached.' };
  }

  if (month.estimatedCostUsd >= limits.perMonth.estimatedCostUsd) {
    return {
      allowed: false,
      reason: `Monthly Gemini cost cap reached ($${month.estimatedCostUsd.toFixed(2)}/$${limits.perMonth.estimatedCostUsd.toFixed(2)}).`,
    };
  }

  return { allowed: true };
}

export function recordServerAiUsage(db, limits, kind, apiResponse, now = new Date()) {
  const meta = apiResponse?.usageMetadata || {};
  const inputTokens = Math.max(0, Math.trunc(Number(meta.promptTokenCount || 0) || 0));
  const outputTokens = Math.max(0, Math.trunc(Number(meta.candidatesTokenCount || 0) || 0));
  const tokenCost =
    (inputTokens / 1_000_000) * limits.pricingUsdPer1M.inputTokens +
    (outputTokens / 1_000_000) * limits.pricingUsdPer1M.outputTokens;
  const flatCost = kind === 'tts' ? limits.pricingUsdPer1M.ttsRequestFlatUsd : 0;
  const costUsd = Number((tokenCost + flatCost).toFixed(6));

  const dayKey = `day:${now.toISOString().slice(0, 10)}`;
  const monthKey = `month:${now.toISOString().slice(0, 7)}`;
  const updatedAt = now.toISOString();

  const stmt = db.prepare(`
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
  `);

  const e = kind === 'enrich' ? 1 : 0;
  const t = kind === 'tts' ? 1 : 0;
  const x = kind === 'explain' ? 1 : 0;

  stmt.run(dayKey, e, t, x, inputTokens, outputTokens, costUsd, updatedAt);
  stmt.run(monthKey, e, t, x, inputTokens, outputTokens, costUsd, updatedAt);
}
