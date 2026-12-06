import type { WordEntry } from '../types/word.ts';

export interface MeaningChoiceOption {
  id: string;
  text: string;
  isCorrect: boolean;
  /** Set when this distractor came from another word in the user's notebook (shown only after reveal) */
  sourceWord?: string;
}

function shuffleWithRng<T>(items: T[], rng: () => number): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function isLikelySynonym(target: WordEntry, candidate: WordEntry): boolean {
  const targetWord = target.word.trim().toLowerCase();
  const candWord = candidate.word.trim().toLowerCase();
  if (targetWord === candWord) return true;
  if (target.synonyms.some((s) => s.trim().toLowerCase() === candWord)) return true;
  if (candidate.synonyms.some((s) => s.trim().toLowerCase() === targetWord)) return true;
  return false;
}

/**
 * Builds 4 shuffled options for Meaning Mode:
 * - 1 true definition
 * - 0 to 2 definitions drawn from the user's OTHER unmastered words (`meaning.box < 3`),
 *   preferring matching part-of-speech and skipping synonyms so answers stay unambiguous
 * - Remaining distractor slots filled from the word's dedicated confusing distractors
 *   (falling back to other notebook definitions if fewer than 3 distractors exist).
 */
export function buildMeaningChoices(
  word: WordEntry,
  allWords: WordEntry[],
  rng: () => number = Math.random
): MeaningChoiceOption[] {
  const trueDef = word.definition.trim();
  const seenDefs = new Set<string>([trueDef.toLowerCase()]);
  const distractors: MeaningChoiceOption[] = [];

  // Choose randomly between 0, 1, or 2 unmastered peer definitions
  const targetUnmasteredCount = Math.floor(rng() * 3); // 0 | 1 | 2

  if (targetUnmasteredCount > 0) {
    const eligibleUnmastered = allWords.filter((other) => {
      if (other.id === word.id) return false;
      if (other.progress.meaning.box >= 3) return false; // only unmastered words
      const def = other.definition.trim();
      if (!def || seenDefs.has(def.toLowerCase())) return false;
      if (isLikelySynonym(word, other)) return false;
      return true;
    });

    // Prefer same part of speech for fair grammatical confusion, then any other unmastered word
    const samePos = shuffleWithRng(
      eligibleUnmastered.filter(
        (w) => word.partOfSpeech !== 'other' && w.partOfSpeech === word.partOfSpeech
      ),
      rng
    );
    const otherPos = shuffleWithRng(
      eligibleUnmastered.filter(
        (w) => word.partOfSpeech === 'other' || w.partOfSpeech !== word.partOfSpeech
      ),
      rng
    );

    const prioritizedPeers = [...samePos, ...otherPos];
    for (const peer of prioritizedPeers) {
      if (distractors.length >= targetUnmasteredCount) break;
      const def = peer.definition.trim();
      if (seenDefs.has(def.toLowerCase())) continue;
      seenDefs.add(def.toLowerCase());
      distractors.push({
        id: `peer_${peer.id}`,
        text: def,
        isCorrect: false,
        sourceWord: peer.word,
      });
    }
  }

  // Fill remaining distractor slots (up to 3 total) from the word's dedicated confusing distractors
  const ownDistractors = shuffleWithRng(word.distractors, rng);
  for (let i = 0; i < ownDistractors.length && distractors.length < 3; i += 1) {
    const text = ownDistractors[i].trim();
    if (!text || seenDefs.has(text.toLowerCase())) continue;
    seenDefs.add(text.toLowerCase());
    distractors.push({
      id: `d_${i}`,
      text,
      isCorrect: false,
    });
  }

  // Final fallback if a manually entered word lacks enough dedicated distractors
  if (distractors.length < 3) {
    const fallbackPeers = shuffleWithRng(
      allWords.filter(
        (other) =>
          other.id !== word.id &&
          other.definition.trim() &&
          !isLikelySynonym(word, other)
      ),
      rng
    );
    for (const peer of fallbackPeers) {
      if (distractors.length >= 3) break;
      const def = peer.definition.trim();
      if (seenDefs.has(def.toLowerCase())) continue;
      seenDefs.add(def.toLowerCase());
      distractors.push({
        id: `fb_${peer.id}`,
        text: def,
        isCorrect: false,
        sourceWord: peer.word,
      });
    }
  }

  const combined: MeaningChoiceOption[] = [
    { id: 'correct', text: trueDef, isCorrect: true },
    ...distractors.slice(0, 3),
  ];

  return shuffleWithRng(combined, rng);
}
