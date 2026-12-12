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

export interface ComputedUserStats {
  totalWords: number;
  mastery: {
    spelling: { new: number; learning: number; familiar: number; mastered: number };
    meaning: { new: number; learning: number; familiar: number; mastered: number };
  };
  attempts7d: number;
  attempts30d: number;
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
}

export function buildUserStatsFromAggregates(
  words: StatsWordLike[],
  aggregates: StatsEventAggregates,
  recentEvents: StatsPracticeEvent[]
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
    } else if (row.mode === 'meaning' || row.mode === 'cloze_choice') {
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
  for (const ev of events) {
    const ts = Date.parse(ev.createdAt);
    if (!Number.isNaN(ts)) {
      if (ts >= cutoff7d) attempts7d += 1;
      if (ts >= cutoff30d) attempts30d += 1;
    }
    const key = `${ev.mode}\u0000${ev.outcome}`;
    const existing = counts.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      counts.set(key, { mode: ev.mode, outcome: ev.outcome, count: 1 });
    }
  }

  return buildUserStatsFromAggregates(
    words,
    { attempts7d, attempts30d, modeOutcomes: [...counts.values()] },
    events
  );
}
