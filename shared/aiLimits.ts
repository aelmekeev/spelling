export type AiEndpointKind = 'enrich' | 'tts' | 'explain';

export interface AiLimitsConfig {
  enabled: boolean;
  maxNewUsersPerDay: number;
  burstWindowMinutes: number;
  maxRequestsPerBurstWindow: number;
  perDay: {
    totalRequests: number;
    enrichRequests: number;
    ttsRequests: number;
    explainRequests: number;
    estimatedTokens: number;
  };
  perMonth: {
    totalRequests: number;
    estimatedTokens: number;
    estimatedCostUsd: number;
  };
  pricingUsdPer1M: {
    inputTokens: number;
    outputTokens: number;
    ttsRequestFlatUsd: number;
  };
}

export interface UsageBucket {
  totalRequests: number;
  enrichRequests: number;
  ttsRequests: number;
  explainRequests: number;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
}

export interface AiUsageSnapshot {
  dayKey: string;
  monthKey: string;
  day: UsageBucket;
  month: UsageBucket;
  recentTimestamps: number[];
}

export interface LimitCheckResult {
  allowed: boolean;
  reason?: string;
}

export function emptyBucket(): UsageBucket {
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

export function utcDayKey(now = new Date()): string {
  return now.toISOString().slice(0, 10); // YYYY-MM-DD
}

export function utcMonthKey(now = new Date()): string {
  return now.toISOString().slice(0, 7); // YYYY-MM
}

function posNum(val: unknown, fallback: number): number {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function normalizeLimitsConfig(raw: Partial<AiLimitsConfig> | undefined): AiLimitsConfig {
  const perDay = raw?.perDay ?? ({} as Partial<AiLimitsConfig['perDay']>);
  const perMonth = raw?.perMonth ?? ({} as Partial<AiLimitsConfig['perMonth']>);
  const pricing = raw?.pricingUsdPer1M ?? ({} as Partial<AiLimitsConfig['pricingUsdPer1M']>);

  return {
    enabled: raw?.enabled !== false,
    maxNewUsersPerDay: Math.max(1, Math.min(50, posNum(raw?.maxNewUsersPerDay, 3))),
    burstWindowMinutes: Math.max(1, posNum(raw?.burstWindowMinutes, 10)),
    maxRequestsPerBurstWindow: posNum(raw?.maxRequestsPerBurstWindow, 20),
    perDay: {
      totalRequests: posNum(perDay.totalRequests, 60),
      enrichRequests: posNum(perDay.enrichRequests, 25),
      ttsRequests: posNum(perDay.ttsRequests, 30),
      explainRequests: posNum(perDay.explainRequests, 20),
      estimatedTokens: posNum(perDay.estimatedTokens, 120000),
    },
    perMonth: {
      totalRequests: posNum(perMonth.totalRequests, 600),
      estimatedTokens: posNum(perMonth.estimatedTokens, 1000000),
      estimatedCostUsd: posNum(perMonth.estimatedCostUsd, 2.0),
    },
    pricingUsdPer1M: {
      inputTokens: posNum(pricing.inputTokens, 0.25),
      outputTokens: posNum(pricing.outputTokens, 1.5),
      ttsRequestFlatUsd: posNum(pricing.ttsRequestFlatUsd, 0.002),
    },
  };
}

/**
 * Evaluates whether an upcoming Gemini API call is allowed under the
 * configured kill-switch, burst window, daily, and monthly budgets.
 */
export function checkAiBudget(
  config: AiLimitsConfig,
  snapshot: AiUsageSnapshot,
  kind: AiEndpointKind,
  nowMs = Date.now()
): LimitCheckResult {
  if (!config.enabled) {
    return {
      allowed: false,
      reason: 'Gemini AI calls are disabled in ai-limits.json.',
    };
  }

  const windowMs = config.burstWindowMinutes * 60 * 1000;
  const recentCount = snapshot.recentTimestamps.filter((ts) => nowMs - ts < windowMs).length;
  if (recentCount >= config.maxRequestsPerBurstWindow) {
    return {
      allowed: false,
      reason: `Short-term Gemini safety limit reached (${config.maxRequestsPerBurstWindow} calls per ${config.burstWindowMinutes} min). Please wait a few minutes.`,
    };
  }

  const { day, month } = snapshot;

  if (day.totalRequests >= config.perDay.totalRequests) {
    return {
      allowed: false,
      reason: `Daily Gemini request limit reached (${day.totalRequests}/${config.perDay.totalRequests}). Update ai-limits.json to raise it.`,
    };
  }

  const kindMap: Record<AiEndpointKind, { used: number; max: number; label: string }> = {
    enrich: {
      used: day.enrichRequests,
      max: config.perDay.enrichRequests,
      label: 'word auto-fill',
    },
    tts: {
      used: day.ttsRequests,
      max: config.perDay.ttsRequests,
      label: 'neural voice TTS',
    },
    explain: {
      used: day.explainRequests,
      max: config.perDay.explainRequests,
      label: 'Explain voice check',
    },
  };
  const k = kindMap[kind];
  if (k.used >= k.max) {
    return {
      allowed: false,
      reason: `Daily ${k.label} limit reached (${k.used}/${k.max}). Update ai-limits.json to adjust.`,
    };
  }

  const dayTokens = day.inputTokens + day.outputTokens;
  if (dayTokens >= config.perDay.estimatedTokens) {
    return {
      allowed: false,
      reason: `Daily Gemini token limit reached (${dayTokens.toLocaleString()}/${config.perDay.estimatedTokens.toLocaleString()}).`,
    };
  }

  if (month.totalRequests >= config.perMonth.totalRequests) {
    return {
      allowed: false,
      reason: `Monthly Gemini request limit reached (${month.totalRequests}/${config.perMonth.totalRequests}). Update ai-limits.json to adjust.`,
    };
  }

  const monthTokens = month.inputTokens + month.outputTokens;
  if (monthTokens >= config.perMonth.estimatedTokens) {
    return {
      allowed: false,
      reason: `Monthly Gemini token limit reached (${monthTokens.toLocaleString()}/${config.perMonth.estimatedTokens.toLocaleString()}).`,
    };
  }

  if (month.estimatedCostUsd >= config.perMonth.estimatedCostUsd) {
    return {
      allowed: false,
      reason: `Monthly Gemini cost cap reached ($${month.estimatedCostUsd.toFixed(2)}/$${config.perMonth.estimatedCostUsd.toFixed(2)}). Update ai-limits.json to adjust.`,
    };
  }

  return { allowed: true };
}

export function extractTokenUsage(apiResponse: unknown): {
  inputTokens: number;
  outputTokens: number;
} {
  if (!apiResponse || typeof apiResponse !== 'object') {
    return { inputTokens: 0, outputTokens: 0 };
  }
  const meta = (apiResponse as { usageMetadata?: Record<string, unknown> }).usageMetadata;
  if (!meta || typeof meta !== 'object') {
    return { inputTokens: 0, outputTokens: 0 };
  }
  const inputTokens = Math.max(0, Math.trunc(Number(meta.promptTokenCount ?? 0) || 0));
  const outputTokens = Math.max(
    0,
    Math.trunc(Number(meta.candidatesTokenCount ?? 0) || 0)
  );
  return { inputTokens, outputTokens };
}

export function estimateCallCostUsd(
  config: AiLimitsConfig,
  kind: AiEndpointKind,
  inputTokens: number,
  outputTokens: number
): number {
  const tokenCost =
    (inputTokens / 1_000_000) * config.pricingUsdPer1M.inputTokens +
    (outputTokens / 1_000_000) * config.pricingUsdPer1M.outputTokens;
  const flat = kind === 'tts' ? config.pricingUsdPer1M.ttsRequestFlatUsd : 0;
  return Number((tokenCost + flat).toFixed(6));
}

export function applyUsageToBucket(
  bucket: UsageBucket,
  kind: AiEndpointKind,
  inputTokens: number,
  outputTokens: number,
  costUsd: number
): UsageBucket {
  return {
    totalRequests: bucket.totalRequests + 1,
    enrichRequests: bucket.enrichRequests + (kind === 'enrich' ? 1 : 0),
    ttsRequests: bucket.ttsRequests + (kind === 'tts' ? 1 : 0),
    explainRequests: bucket.explainRequests + (kind === 'explain' ? 1 : 0),
    inputTokens: bucket.inputTokens + inputTokens,
    outputTokens: bucket.outputTokens + outputTokens,
    estimatedCostUsd: Number((bucket.estimatedCostUsd + costUsd).toFixed(6)),
  };
}

export function normalizeUsageSnapshot(
  raw: Partial<AiUsageSnapshot> | null | undefined,
  config: AiLimitsConfig,
  now = new Date()
): AiUsageSnapshot {
  const dayKey = utcDayKey(now);
  const monthKey = utcMonthKey(now);
  const nowMs = now.getTime();
  const windowMs = config.burstWindowMinutes * 60 * 1000;
  const recentTimestamps = Array.isArray(raw?.recentTimestamps)
    ? raw.recentTimestamps.filter(
        (ts) => typeof ts === 'number' && Number.isFinite(ts) && nowMs - ts < windowMs
      )
    : [];

  return {
    dayKey,
    monthKey,
    day: raw?.dayKey === dayKey && raw.day ? { ...emptyBucket(), ...raw.day } : emptyBucket(),
    month:
      raw?.monthKey === monthKey && raw.month ? { ...emptyBucket(), ...raw.month } : emptyBucket(),
    recentTimestamps,
  };
}

export function recordUsageInSnapshot(
  snapshot: AiUsageSnapshot,
  config: AiLimitsConfig,
  kind: AiEndpointKind,
  apiResponse: unknown,
  now = new Date()
): AiUsageSnapshot {
  const fresh = normalizeUsageSnapshot(snapshot, config, now);
  const { inputTokens, outputTokens } = extractTokenUsage(apiResponse);
  const costUsd = estimateCallCostUsd(config, kind, inputTokens, outputTokens);
  return {
    dayKey: fresh.dayKey,
    monthKey: fresh.monthKey,
    day: applyUsageToBucket(fresh.day, kind, inputTokens, outputTokens, costUsd),
    month: applyUsageToBucket(fresh.month, kind, inputTokens, outputTokens, costUsd),
    recentTimestamps: [...fresh.recentTimestamps, now.getTime()],
  };
}
