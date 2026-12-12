import type { PracticeEventMode } from './spacedRepetition.ts';
import type { ExplainVerdict, WordProgressInput } from './validation.ts';

export interface StatsWordLike {
  id: string;
  word: string;
  progress: WordProgressInput;
}

export interface StatsPracticeEvent {
  id: string;
  word: string;
  mode: string;
  outcome: string;
  createdAt: string;
}

export const DEFAULT_DAILY_GOAL = 30;

export interface DailyStudyPoint {
  /** UTC calendar date in YYYY-MM-DD format */
  date: string;
  count: number;
}

export interface ComputedUserStats {
  totalWords: number;
  mastery: {
    spelling: { new: number; learning: number; familiar: number; mastered: number };
    meaning: { new: number; learning: number; familiar: number; mastered: number };
  };
  attempts7d: number;
  attempts30d: number;
  /** Last 7 UTC calendar days ordered oldest -> today */
  dailyActivity: DailyStudyPoint[];
  byMode: {
    spelling: { attempts: number; confident: number; hinted: number; missed: number };
    meaning: { attempts: number; confident: number; hinted: number; missed: number };
    explain: { attempts: number; spotOn: number; almost: number; notQuite: number };
  };
  trickyWords: Array<{
    id: string;
    word: string;
    spellingAttempts: number;
    spellingCorrect: number;
    meaningAttempts: number;
    meaningCorrect: number;
  }>;
  recentEvents: Array<{
    id: string;
    word: string;
    mode: PracticeEventMode;
    outcome: 'correct' | 'hinted' | 'incorrect' | ExplainVerdict;
    createdAt: string;
  }>;
}

export interface ModeOutcomeCount {
  mode: string;
  outcome: string;
  count: number;
}

export interface StatsEventAggregates {
  attempts7d: number;
  attempts30d: number;
  modeOutcomes: ModeOutcomeCount[];
  /** Optional map/list of YYYY-MM-DD -> practice card counts for the last 7 days */
  dailyCounts?: DailyStudyPoint[];
}

export function utcDateKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Builds a contiguous N-day study series ending on `nowMs` (ordered oldest -> today),
 * filling missed days with `count: 0`.
 */
export function buildDailyActivitySeries(
  counts: ReadonlyArray<DailyStudyPoint> | ReadonlyMap<string, number>,
  nowMs = Date.now(),
  days = 7
): DailyStudyPoint[] {
  const byDate = new Map<string, number>();
  if (Array.isArray(counts)) {
    for (const item of counts) {
      byDate.set(item.date, Math.max(0, Math.trunc(Number(item.count) || 0)));
    }
  } else {
    for (const [date, count] of (counts as ReadonlyMap<string, number>).entries()) {
      byDate.set(date, Math.max(0, Math.trunc(Number(count) || 0)));
    }
  }

  const dayMs = 24 * 60 * 60 * 1000;
  const series: DailyStudyPoint[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const date = utcDateKey(nowMs - offset * dayMs);
    series.push({ date, count: byDate.get(date) ?? 0 });
  }
  return series;
}

export function buildUserStatsFromAggregates(
  words: StatsWordLike[],
  aggregates: StatsEventAggregates,
  recentEvents: StatsPracticeEvent[],
  nowMs = Date.now()
): ComputedUserStats {
  const mastery = {
    spelling: { new: 0, learning: 0, familiar: 0, mastered: 0 },
    meaning: { new: 0, learning: 0, familiar: 0, mastered: 0 },
  };
  const trickyWords: ComputedUserStats['trickyWords'] = [];

  const classify = (
    track?: { attempts: number; box: number }
  ): keyof typeof mastery.spelling => {
    if (!track || track.attempts === 0) return 'new';
    if (track.box <= 1) return 'learning';
    if (track.box === 2) return 'familiar';
    return 'mastered';
  };

  for (const w of words) {
    const sp = w.progress.spelling;
    const mn = w.progress.meaning;
    mastery.spelling[classify(sp)] += 1;
    mastery.meaning[classify(mn)] += 1;
    if ((sp.attempts > 0 && sp.box <= 1) || (mn.attempts > 0 && mn.box <= 1)) {
      trickyWords.push({
        id: w.id,
        word: w.word,
        spellingAttempts: sp.attempts,
        spellingCorrect: sp.correct,
        meaningAttempts: mn.attempts,
        meaningCorrect: mn.correct,
      });
    }
  }

  trickyWords.sort((a, b) => {
    const missA = a.spellingAttempts - a.spellingCorrect + (a.meaningAttempts - a.meaningCorrect);
    const missB = b.spellingAttempts - b.spellingCorrect + (b.meaningAttempts - b.meaningCorrect);
    return missB - missA;
  });

  const byMode: ComputedUserStats['byMode'] = {
    spelling: { attempts: 0, confident: 0, hinted: 0, missed: 0 },
    meaning: { attempts: 0, confident: 0, hinted: 0, missed: 0 },
    explain: { attempts: 0, spotOn: 0, almost: 0, notQuite: 0 },
  };

  for (const row of aggregates.modeOutcomes) {
    const cnt = Math.max(0, Math.trunc(Number(row.count) || 0));
    if (cnt === 0) continue;
    if (row.mode === 'spelling' || row.mode === 'cloze_spelling') {
      byMode.spelling.attempts += cnt;
      if (row.outcome === 'correct') byMode.spelling.confident += cnt;
      else if (row.outcome === 'hinted') byMode.spelling.hinted += cnt;
      else byMode.spelling.missed += cnt;
    } else if (
      row.mode === 'meaning' ||
      row.mode === 'cloze_choice' ||
      row.mode === 'synonym_antonym'
    ) {
      byMode.meaning.attempts += cnt;
      if (row.outcome === 'correct') byMode.meaning.confident += cnt;
      else if (row.outcome === 'hinted') byMode.meaning.hinted += cnt;
      else byMode.meaning.missed += cnt;
    } else if (row.mode === 'explain') {
      byMode.explain.attempts += cnt;
      if (row.outcome === 'spot_on') byMode.explain.spotOn += cnt;
      else if (row.outcome === 'almost') byMode.explain.almost += cnt;
      else byMode.explain.notQuite += cnt;
    }
  }

  return {
    totalWords: words.length,
    mastery,
    attempts7d: Math.max(0, Math.trunc(Number(aggregates.attempts7d) || 0)),
    attempts30d: Math.max(0, Math.trunc(Number(aggregates.attempts30d) || 0)),
    dailyActivity: buildDailyActivitySeries(aggregates.dailyCounts ?? [], nowMs, 7),
    byMode,
    trickyWords: trickyWords.slice(0, 12),
    recentEvents: recentEvents.slice(0, 25).map((ev) => ({
      id: ev.id,
      word: ev.word,
      mode: ev.mode as PracticeEventMode,
      outcome: ev.outcome as 'correct' | 'hinted' | 'incorrect' | ExplainVerdict,
      createdAt: ev.createdAt,
    })),
  };
}

export function computeUserStats(
  words: StatsWordLike[],
  events: StatsPracticeEvent[],
  nowMs = Date.now()
): ComputedUserStats {
  const cutoff7d = nowMs - 7 * 24 * 60 * 60 * 1000;
  const cutoff30d = nowMs - 30 * 24 * 60 * 60 * 1000;
  let attempts7d = 0;
  let attempts30d = 0;

  const counts = new Map<string, ModeOutcomeCount>();
  const dailyMap = new Map<string, number>();
  for (const ev of events) {
    const ts = Date.parse(ev.createdAt);
    if (!Number.isNaN(ts)) {
      if (ts >= cutoff7d) attempts7d += 1;
      if (ts >= cutoff30d) attempts30d += 1;
      const dayKey = utcDateKey(ts);
      dailyMap.set(dayKey, (dailyMap.get(dayKey) ?? 0) + 1);
    }
    const key = `${ev.mode}\u0000${ev.outcome}`;
    const existing = counts.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      counts.set(key, { mode: ev.mode, outcome: ev.outcome, count: 1 });
    }
  }

  const dailyCounts: DailyStudyPoint[] = [...dailyMap.entries()].map(([date, count]) => ({
    date,
    count,
  }));

  return buildUserStatsFromAggregates(
    words,
    { attempts7d, attempts30d, modeOutcomes: [...counts.values()], dailyCounts },
    events,
    nowMs
  );
}
