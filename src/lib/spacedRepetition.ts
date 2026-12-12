import {
  getTrackMasteryLabel,
  isTrackDue,
  updateTrackProgress,
  updateWordProgressForMode,
  type MasteryLabel,
} from '../../shared/spacedRepetition.ts';
import type { TrackProgressInput } from '../../shared/validation.ts';
import type { PracticeMode, SessionCard, WordEntry } from '../types/word.ts';

export {
  getTrackMasteryLabel,
  isTrackDue,
  updateTrackProgress,
  updateWordProgressForMode,
  type MasteryLabel,
};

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
