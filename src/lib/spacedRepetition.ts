import {
  getTrackMasteryLabel,
  isTrackDue,
  updateTrackProgress,
  updateWordProgressForMode,
  type MasteryLabel,
  type PracticeEventMode,
} from '../../shared/spacedRepetition.ts';
import type { TrackProgressInput } from '../../shared/validation.ts';
import type { PracticeMode, SessionCard, WordEntry } from '../types/word.ts';
import { hasSynonymOrAntonym } from './synonymAntonymOptions.ts';

export {
  getTrackMasteryLabel,
  isTrackDue,
  updateTrackProgress,
  updateWordProgressForMode,
  type MasteryLabel,
  type PracticeEventMode,
};

export function isBrandNewWord(word: Pick<WordEntry, 'progress'>): boolean {
  return (
    word.progress.spelling.attempts === 0 &&
    word.progress.meaning.attempts === 0 &&
    word.progress.explain.attempts === 0
  );
}

export function formatPracticeModeLabel(mode: PracticeEventMode): string {
  switch (mode) {
    case 'spelling':
      return 'Spelling';
    case 'meaning':
      return 'Meaning';
    case 'cloze_choice':
      return 'Cloze choice';
    case 'cloze_spelling':
      return 'Cloze spelling';
    case 'synonym_antonym':
      return 'Synonyms & Antonyms';
    case 'explain':
      return 'Explain';
  }
}

function hasDefinition(word: WordEntry): boolean {
  return (
    Boolean(word.definition.trim()) ||
    (Array.isArray(word.definitions) && word.definitions.some((d) => d.trim().length > 0))
  );
}

function hasExampleSentence(word: WordEntry): boolean {
  return (
    Array.isArray(word.exampleSentences) &&
    word.exampleSentences.some((s) => s.trim().length > 0)
  );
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

type MixedCandidateMode =
  | 'spelling'
  | 'meaning'
  | 'cloze_choice'
  | 'cloze_spelling'
  | 'synonym_antonym';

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
      return hasDefinition(w);
    }
    if (mode === 'cloze_choice') {
      return hasExampleSentence(w);
    }
    if (mode === 'cloze_spelling') {
      return hasExampleSentence(w) && hasDefinition(w);
    }
    if (mode === 'synonym_antonym') {
      return hasSynonymOrAntonym(w);
    }
    return true;
  });

  if (trickyOnly) {
    eligible = eligible.filter((w) => {
      const spTricky = w.progress.spelling.attempts > 0 && w.progress.spelling.box <= 1;
      const mnTricky = w.progress.meaning.attempts > 0 && w.progress.meaning.box <= 1;
      if (mode === 'spelling') return spTricky;
      if (
        mode === 'meaning' ||
        mode === 'explain' ||
        mode === 'cloze_choice' ||
        mode === 'synonym_antonym'
      ) {
        return mnTricky;
      }
      return spTricky || mnTricky;
    });
  }

  if (eligible.length === 0) return [];

  const scored = eligible.map((word) => {
    const score =
      mode === 'spelling'
        ? trackPriorityScore(word.progress.spelling, nowMs)
        : mode === 'meaning' ||
            mode === 'explain' ||
            mode === 'cloze_choice' ||
            mode === 'synonym_antonym'
          ? trackPriorityScore(word.progress.meaning, nowMs)
          : Math.max(
              trackPriorityScore(word.progress.spelling, nowMs),
              trackPriorityScore(word.progress.meaning, nowMs)
            );
    return { word, score };
  });

  scored.sort((a, b) => b.score - a.score);

  const selected = scored.slice(0, Math.max(1, count)).map((s) => s.word);

  if (mode !== 'mixed') {
    return selected.map((word) => ({ word, mode }));
  }

  // Mixed mode blends all 5 non-Beta modes (spelling, meaning, cloze_choice, cloze_spelling, synonym_antonym),
  // favouring each word's weaker skill while rotating modes evenly across the session.
  const modeCounts: Record<MixedCandidateMode, number> = {
    spelling: 0,
    meaning: 0,
    cloze_choice: 0,
    cloze_spelling: 0,
    synonym_antonym: 0,
  };

  return selected.map((word) => {
    const canMeaning = hasDefinition(word);
    const canSentence = hasExampleSentence(word);
    const canSynAnt = hasSynonymOrAntonym(word);
    const available: MixedCandidateMode[] = ['spelling'];
    if (canMeaning) available.push('meaning');
    if (canSentence) available.push('cloze_choice');
    if (canSentence && canMeaning) available.push('cloze_spelling');
    if (canSynAnt) available.push('synonym_antonym');

    const spBox = word.progress.spelling.box;
    const mnBox = word.progress.meaning.box;

    let preferredOrder: MixedCandidateMode[];
    if (mnBox < spBox) {
      // Meaning needs work: use cloze_choice & synonym_antonym to scaffold < Familiar, meaning/cloze_spelling to master
      preferredOrder =
        mnBox < 2
          ? ['cloze_choice', 'synonym_antonym', 'meaning', 'cloze_spelling', 'spelling']
          : ['meaning', 'cloze_spelling', 'cloze_choice', 'synonym_antonym', 'spelling'];
    } else if (spBox < mnBox) {
      preferredOrder = ['spelling', 'cloze_spelling', 'meaning', 'cloze_choice', 'synonym_antonym'];
    } else {
      preferredOrder = ['spelling', 'meaning', 'cloze_choice', 'cloze_spelling', 'synonym_antonym'];
    }

    const validPreferred = preferredOrder.filter((m) => available.includes(m));
    const skillPool =
      mnBox < spBox
        ? validPreferred.filter((m) => m !== 'spelling')
        : spBox < mnBox
          ? validPreferred.filter((m) => m === 'spelling' || m === 'cloze_spelling')
          : validPreferred;
    const pool = skillPool.length > 0 ? skillPool : validPreferred;

    // Pick the least-used mode in the pool to ensure balanced variety across all non-Beta modes
    let chosen = pool[0];
    for (const candidate of pool) {
      if (modeCounts[candidate] < modeCounts[chosen]) {
        chosen = candidate;
      }
    }
    modeCounts[chosen] += 1;
    return { word, mode: chosen };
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
