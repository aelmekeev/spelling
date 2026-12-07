import type { ExplainVerdict, TrackProgressInput, WordProgressInput } from '../../shared/validation.ts';
import type { PracticeMode, SessionCard, WordEntry } from '../types/word.ts';

/**
 * Leitner box review intervals in days:
 * Box 0: New / missed -> review immediately
 * Box 1: Learning -> 1 day
 * Box 2: Familiar -> 3 days
 * Box 3: Confident -> 7 days
 * Box 4: Mastered -> 18 days
 */
const BOX_INTERVAL_DAYS = [0, 1, 3, 7, 18] as const;

export type MasteryLabel = 'New' | 'Learning' | 'Familiar' | 'Mastered';

export function getTrackMasteryLabel(track: TrackProgressInput): MasteryLabel {
  if (track.attempts === 0) return 'New';
  if (track.box <= 1) return 'Learning';
  if (track.box <= 2) return 'Familiar';
  return 'Mastered';
}

export function isTrackDue(track: TrackProgressInput, nowMs = Date.now()): boolean {
  const nextMs = Date.parse(track.nextReviewAt);
  if (Number.isNaN(nextMs)) return true;
  return nextMs <= nowMs;
}

export function updateTrackProgress(
  track: TrackProgressInput,
  result: 'correct' | 'hinted' | 'incorrect',
  now = new Date()
): TrackProgressInput {
  const nowIso = now.toISOString();
  let nextBox = track.box;
  let nextStreak = track.streak;

  if (result === 'correct') {
    nextBox = Math.min(4, track.box + 1);
    nextStreak = track.streak + 1;
  } else if (result === 'hinted') {
    // Keep current box (max 1) so the word returns soon without feeling punitive
    nextBox = Math.min(1, track.box);
    nextStreak = 0;
  } else {
    nextBox = 0;
    nextStreak = 0;
  }

  const intervalDays = BOX_INTERVAL_DAYS[nextBox] ?? 0;
  const nextReview = new Date(now.getTime() + intervalDays * 24 * 60 * 60 * 1000);

  return {
    box: nextBox,
    streak: nextStreak,
    attempts: track.attempts + 1,
    correct: track.correct + (result === 'correct' ? 1 : 0),
    nextReviewAt: nextReview.toISOString(),
    lastPracticedAt: nowIso,
  };
}

export function updateWordProgressForMode(
  progress: WordProgressInput,
  mode: 'spelling' | 'meaning' | 'explain',
  outcome: 'correct' | 'hinted' | 'incorrect' | ExplainVerdict,
  now = new Date()
): WordProgressInput {
  if (mode === 'spelling') {
    const mapped =
      outcome === 'correct' || outcome === 'hinted' || outcome === 'incorrect'
        ? outcome
        : 'incorrect';
    return {
      ...progress,
      spelling: updateTrackProgress(progress.spelling, mapped, now),
    };
  }
  if (mode === 'meaning') {
    const mapped =
      outcome === 'correct' || outcome === 'hinted' || outcome === 'incorrect'
        ? outcome
        : 'incorrect';
    return {
      ...progress,
      meaning: updateTrackProgress(progress.meaning, mapped, now),
    };
  }
  // Explain mode also gently nudges meaning mastery when spot_on
  const verdict: ExplainVerdict =
    outcome === 'spot_on' || outcome === 'almost' || outcome === 'not_quite'
      ? outcome
      : 'almost';
  const meaningResult =
    verdict === 'spot_on' ? 'correct' : verdict === 'almost' ? 'hinted' : 'incorrect';
  return {
    ...progress,
    meaning: updateTrackProgress(progress.meaning, meaningResult, now),
    explain: {
      attempts: progress.explain.attempts + 1,
      lastVerdict: verdict,
      lastPracticedAt: now.toISOString(),
    },
  };
}

function trackPriorityScore(track: TrackProgressInput, nowMs: number): number {
  const due = isTrackDue(track, nowMs);
  const accuracy = track.attempts > 0 ? track.correct / track.attempts : 0.5;
  let score = 0;
  // Missed/tricky words come first
  if (track.attempts > 0 && track.box === 0) score += 500;
  // Due for review
  if (due) score += 250;
  // Lower box -> higher priority
  score += (4 - track.box) * 40;
  // Lower accuracy -> slightly higher priority
  score += Math.round((1 - accuracy) * 35);
  // Subtle jitter so sessions don't always repeat the identical order
  score += Math.random() * 12;
  return score;
}

export function buildPracticeSession(options: {
  words: WordEntry[];
  mode: PracticeMode;
  count: number;
  tagFilter?: string;
  trickyOnly?: boolean;
  nowMs?: number;
}): SessionCard[] {
  const { words, mode, count, tagFilter, trickyOnly = false, nowMs = Date.now() } = options;

  let eligible = words.filter((w) => {
    if (w.flagged) return false;
    if (tagFilter && tagFilter !== '__all__') {
      if (!w.tags.some((t) => t.toLowerCase() === tagFilter.toLowerCase())) {
        return false;
      }
    }
    if (mode === 'meaning') {
      return Boolean(w.definition.trim());
    }
    return true;
  });

  if (trickyOnly) {
    eligible = eligible.filter((w) => {
      const spTricky = w.progress.spelling.attempts > 0 && w.progress.spelling.box <= 1;
      const mnTricky = w.progress.meaning.attempts > 0 && w.progress.meaning.box <= 1;
      if (mode === 'spelling') return spTricky;
      if (mode === 'meaning' || mode === 'explain') return mnTricky;
      return spTricky || mnTricky;
    });
  }

  if (eligible.length === 0) return [];

  const scored = eligible.map((word) => {
    const score =
      mode === 'spelling'
        ? trackPriorityScore(word.progress.spelling, nowMs)
        : mode === 'meaning' || mode === 'explain'
          ? trackPriorityScore(word.progress.meaning, nowMs)
          : Math.max(
              trackPriorityScore(word.progress.spelling, nowMs),
              trackPriorityScore(word.progress.meaning, nowMs)
            );
    return { word, score };
  });

  scored.sort((a, b) => b.score - a.score);

  const selected = scored.slice(0, Math.max(1, count)).map((s) => s.word);

  return selected.map((word, idx) => {
    if (mode === 'mixed') {
      const canMeaning = Boolean(word.definition.trim());
      if (!canMeaning) {
        return { word, mode: 'spelling' };
      }
      // Prefer whichever skill is weaker for this word, alternating gently when tied
      const spBox = word.progress.spelling.box;
      const mnBox = word.progress.meaning.box;
      const chosenMode =
        spBox < mnBox ? 'spelling' : mnBox < spBox ? 'meaning' : idx % 2 === 0 ? 'spelling' : 'meaning';
      return { word, mode: chosenMode };
    }
    return { word, mode };
  });
}

export function computeLibraryStats(words: WordEntry[], nowMs = Date.now()) {
  let spellingMastered = 0;
  let meaningMastered = 0;
  let dueSpelling = 0;
  let dueMeaning = 0;
  let trickyCount = 0;

  for (const w of words) {
    if (w.progress.spelling.box >= 3) spellingMastered += 1;
    if (w.progress.meaning.box >= 3) meaningMastered += 1;
    if (w.flagged) continue;
    if (isTrackDue(w.progress.spelling, nowMs)) dueSpelling += 1;
    if (w.definition.trim() && isTrackDue(w.progress.meaning, nowMs)) dueMeaning += 1;
    const isTricky =
      (w.progress.spelling.attempts > 0 && w.progress.spelling.box <= 1) ||
      (w.progress.meaning.attempts > 0 && w.progress.meaning.box <= 1);
    if (isTricky) trickyCount += 1;
  }

  return {
    total: words.length,
    spellingMastered,
    meaningMastered,
    dueSpelling,
    dueMeaning,
    trickyCount,
  };
}
