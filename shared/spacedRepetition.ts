import type { ExplainVerdict, TrackProgressInput, WordProgressInput } from './validation.ts';

/**
 * Leitner box review intervals in days:
 * Box 0: New / missed -> review immediately
 * Box 1: Learning -> 1 day
 * Box 2: Familiar -> 3 days
 * Box 3: Confident -> 7 days
 * Box 4: Mastered -> 18 days
 */
export const BOX_INTERVAL_DAYS = [0, 1, 3, 7, 18] as const;

export type MasteryLabel = 'New' | 'Learning' | 'Familiar' | 'Mastered';
export type PracticeEventMode =
  | 'spelling'
  | 'meaning'
  | 'explain'
  | 'cloze_choice'
  | 'cloze_spelling'
  | 'synonym_antonym';
export type PracticeEventOutcome = 'correct' | 'hinted' | 'incorrect' | ExplainVerdict;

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
  now = new Date(),
  maxBox = 4
): TrackProgressInput {
  const nowIso = now.toISOString();
  let nextBox = track.box;
  let nextStreak = track.streak;

  if (result === 'correct') {
    const cappedMax = Math.max(0, Math.min(4, maxBox));
    // Never demote a word that already exceeded cappedMax (e.g. a Mastered word practised in Cloze Choice)
    nextBox = Math.max(track.box, Math.min(cappedMax, track.box + 1));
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
  mode: PracticeEventMode,
  outcome: PracticeEventOutcome,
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
  if (mode === 'cloze_choice' || mode === 'synonym_antonym') {
    const mapped =
      outcome === 'correct' || outcome === 'hinted' || outcome === 'incorrect'
        ? outcome
        : 'incorrect';
    // Cloze Choice and Synonyms & Antonyms build meaning up to Familiar (box 2) without promoting to Mastered (box 3+)
    return {
      ...progress,
      meaning: updateTrackProgress(progress.meaning, mapped, now, 2),
    };
  }
  if (mode === 'cloze_spelling') {
    const mapped =
      outcome === 'correct' || outcome === 'hinted' || outcome === 'incorrect'
        ? outcome
        : 'incorrect';
    // Cloze Spelling requires active recall + hint-free spelling: unhinted correct advances both tracks uncapped;
    // hinted/incorrect updates spelling only without unfairly penalising meaning for a spelling slip.
    return {
      ...progress,
      spelling: updateTrackProgress(progress.spelling, mapped, now),
      meaning:
        mapped === 'correct'
          ? updateTrackProgress(progress.meaning, 'correct', now)
          : progress.meaning,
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
