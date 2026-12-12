import { describe, expect, it } from 'vitest';
import {
  applyUsageToBucket,
  checkAiBudget,
  emptyBucket,
  estimateCallCostUsd,
  extractTokenUsage,
  normalizeLimitsConfig,
  normalizeUsageSnapshot,
  recordUsageInSnapshot,
} from '../shared/aiLimits.ts';

describe('Gemini AI usage limits & cost protection', () => {
  const cfg = normalizeLimitsConfig({
    enabled: true,
    burstWindowMinutes: 10,
    maxRequestsPerBurstWindow: 3,
    perDay: {
      totalRequests: 10,
      enrichRequests: 2,
      ttsRequests: 5,
      explainRequests: 4,
      estimatedTokens: 50000,
    },
    perMonth: {
      totalRequests: 100,
      estimatedTokens: 500000,
      estimatedCostUsd: 1.0,
    },
    pricingUsdPer1M: {
      inputTokens: 0.25,
      outputTokens: 1.5,
      ttsRequestFlatUsd: 0.002,
    },
  });

  const makeSnap = (overrides?: Partial<ReturnType<typeof emptyBucket>>) => ({
    dayKey: '2026-12-05',
    monthKey: '2026-12',
    day: { ...emptyBucket(), ...overrides },
    month: { ...emptyBucket(), ...overrides },
    recentTimestamps: [] as number[],
  });

  it('blocks immediately when kill-switch enabled=false', () => {
    const res = checkAiBudget({ ...cfg, enabled: false }, makeSnap(), 'enrich');
    expect(res.allowed).toBe(false);
    expect(res.reason).toContain('disabled');
  });

  it('enforces short-term burst window cap', () => {
    const now = 1_700_000_000_000;
    const snap = makeSnap();
    snap.recentTimestamps = [now - 1000, now - 2000, now - 3000];
    const blocked = checkAiBudget(cfg, snap, 'tts', now);
    expect(blocked.allowed).toBe(false);

    // Older timestamps outside 10-minute window are ignored
    snap.recentTimestamps = [now - 11 * 60 * 1000, now - 12 * 60 * 1000, now - 13 * 60 * 1000];
    expect(checkAiBudget(cfg, snap, 'tts', now).allowed).toBe(true);
  });

  it('enforces per-feature daily cap and monthly USD cost cap', () => {
    const enrichFull = checkAiBudget(cfg, makeSnap({ enrichRequests: 2 }), 'enrich');
    expect(enrichFull.allowed).toBe(false);
    // TTS is still allowed even if enrich cap is reached
    expect(checkAiBudget(cfg, makeSnap({ enrichRequests: 2 }), 'tts').allowed).toBe(true);

    const costFull = checkAiBudget(cfg, makeSnap({ estimatedCostUsd: 1.0 }), 'explain');
    expect(costFull.allowed).toBe(false);
    expect(costFull.reason).toContain('$1.00');
  });

  it('extracts Gemini token usage and accumulates estimated cost accurately', () => {
    const tokens = extractTokenUsage({
      usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 500 },
    });
    expect(tokens).toEqual({ inputTokens: 1000, outputTokens: 500 });

    const cost = estimateCallCostUsd(cfg, 'tts', 1000, 500);
    expect(cost).toBeCloseTo(0.003, 5);

    const updated = applyUsageToBucket(emptyBucket(), 'tts', 1000, 500, cost);
    expect(updated.totalRequests).toBe(1);
    expect(updated.ttsRequests).toBe(1);
    expect(updated.inputTokens).toBe(1000);
    expect(updated.estimatedCostUsd).toBe(cost);
  });

  it('rolls over daily/monthly usage snapshots and enforces browser-mode budget', () => {
    const day1 = new Date('2026-12-07T10:00:00.000Z');
    let snap = normalizeUsageSnapshot(null, cfg, day1);
    snap = recordUsageInSnapshot(
      snap,
      cfg,
      'enrich',
      { usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 100 } },
      day1
    );
    snap = recordUsageInSnapshot(
      snap,
      cfg,
      'enrich',
      { usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 100 } },
      new Date('2026-12-07T10:01:00.000Z')
    );

    // Daily enrich cap (2) is now reached
    expect(checkAiBudget(cfg, snap, 'enrich', new Date('2026-12-07T10:02:00.000Z').getTime()).allowed).toBe(
      false
    );

    // Next UTC day resets daily bucket & prunes old burst timestamps while preserving monthly totals
    const day2 = new Date('2026-12-08T08:00:00.000Z');
    const rolled = normalizeUsageSnapshot(snap, cfg, day2);
    expect(rolled.day.totalRequests).toBe(0);
    expect(rolled.month.totalRequests).toBe(2);
    expect(rolled.recentTimestamps).toEqual([]);
    expect(checkAiBudget(cfg, rolled, 'enrich', day2.getTime()).allowed).toBe(true);
  });
});
