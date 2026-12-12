import type { PartOfSpeech } from '../../shared/validation.ts';
import type { WordEntry } from '../types/word.ts';
import { maskWordInSentence } from './diff.ts';
import { getWordDefinitions } from './meaningOptions.ts';

export interface ClozeChoiceOption {
  id: string;
  word: string;
  definition: string;
  isCorrect: boolean;
}

const FALLBACK_PEER_WORDS: Partial<
  Record<PartOfSpeech, Array<{ word: string; definition: string }>>
> & { other: Array<{ word: string; definition: string }> } = {
  adjective: [
    { word: 'reluctant', definition: 'Unwilling or hesitant to do something.' },
    { word: 'imminent', definition: 'About to happen very soon.' },
    { word: 'meticulous', definition: 'Showing very great care and attention to detail.' },
    { word: 'resilient', definition: 'Able to recover quickly from difficulties.' },
  ],
  verb: [
    { word: 'persevere', definition: 'To keep trying despite difficulty.' },
    { word: 'scrutinise', definition: 'To examine something closely and carefully.' },
    { word: 'exaggerate', definition: 'To make something sound bigger or worse than it is.' },
    { word: 'accommodate', definition: 'To provide space or make room for someone.' },
  ],
  noun: [
    { word: 'dilemma', definition: 'A difficult situation requiring a hard choice.' },
    { word: 'endeavour', definition: 'A serious attempt to achieve something.' },
    { word: 'sanctuary', definition: 'A safe and peaceful place of refuge.' },
    { word: 'nuisance', definition: 'Something or someone that causes annoyance.' },
  ],
  adverb: [
    { word: 'reluctantly', definition: 'In an unwilling or hesitant manner.' },
    { word: 'swiftly', definition: 'Very quickly and smoothly.' },
    { word: 'cautiously', definition: 'In a careful way to avoid danger or mistakes.' },
    { word: 'briefly', definition: 'For a short time only.' },
  ],
  other: [
    { word: 'reluctant', definition: 'Unwilling or hesitant to do something.' },
    { word: 'meticulous', definition: 'Showing very great care and attention to detail.' },
    { word: 'endeavour', definition: 'A serious attempt to achieve something.' },
    { word: 'persevere', definition: 'To keep trying despite difficulty.' },
  ],
};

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
 * Picks an example sentence for Cloze practice, preferring sentences where
 * the target word (or inflection) is visibly masked.
 */
export function pickClozeSentence(
  word: Pick<WordEntry, 'word' | 'exampleSentences'>,
  rng: () => number = Math.random
): string {
  const nonEmpty = (word.exampleSentences ?? []).map((s) => s.trim()).filter(Boolean);
  if (nonEmpty.length === 0) return '';
  const maskable = nonEmpty.filter((s) => maskWordInSentence(s, word.word) !== s);
  const pool = maskable.length > 0 ? maskable : nonEmpty;
  const idx = Math.min(pool.length - 1, Math.floor(rng() * pool.length));
  return pool[idx];
}

/**
 * Builds 4 shuffled word choices for Cloze Choice mode:
 * - 1 target word
 * - 3 peer words drawn from the user's notebook (preferring matching part of speech
 *   and skipping synonyms), topped up from built-in UK 11+ fallbacks if needed.
 */
export function buildClozeWordChoices(
  word: WordEntry,
  allWords: WordEntry[],
  rng: () => number = Math.random
): ClozeChoiceOption[] {
  const seenWords = new Set<string>([word.word.trim().toLowerCase()]);
  const distractors: ClozeChoiceOption[] = [];

  const eligible = allWords.filter((other) => {
    if (other.id === word.id) return false;
    const lower = other.word.trim().toLowerCase();
    if (!lower || seenWords.has(lower)) return false;
    if (isLikelySynonym(word, other)) return false;
    return true;
  });

  const samePos = shuffleWithRng(
    eligible.filter(
      (w) => word.partOfSpeech !== 'other' && w.partOfSpeech === word.partOfSpeech
    ),
    rng
  );
  const otherPos = shuffleWithRng(
    eligible.filter(
      (w) => word.partOfSpeech === 'other' || w.partOfSpeech !== word.partOfSpeech
    ),
    rng
  );

  for (const peer of [...samePos, ...otherPos]) {
    if (distractors.length >= 3) break;
    const lower = peer.word.trim().toLowerCase();
    if (seenWords.has(lower)) continue;
    seenWords.add(lower);
    const defs = getWordDefinitions(peer);
    distractors.push({
      id: `peer_${peer.id}`,
      word: peer.word,
      definition: defs[0] ?? '',
      isCorrect: false,
    });
  }

  if (distractors.length < 3) {
    const posFallbacks = FALLBACK_PEER_WORDS[word.partOfSpeech] ?? FALLBACK_PEER_WORDS.other;
    const extraFallbacks = [
      ...posFallbacks,
      ...FALLBACK_PEER_WORDS.other,
      ...(FALLBACK_PEER_WORDS.adjective ?? []),
    ];
    for (let i = 0; i < extraFallbacks.length && distractors.length < 3; i += 1) {
      const fb = extraFallbacks[i];
      const lower = fb.word.toLowerCase();
      if (seenWords.has(lower)) continue;
      if (word.synonyms.some((s) => s.trim().toLowerCase() === lower)) continue;
      seenWords.add(lower);
      distractors.push({
        id: `fb_${i}_${lower}`,
        word: fb.word,
        definition: fb.definition,
        isCorrect: false,
      });
    }
  }

  const targetDefs = getWordDefinitions(word);
  const combined: ClozeChoiceOption[] = [
    {
      id: 'correct',
      word: word.word,
      definition: targetDefs[0] ?? '',
      isCorrect: true,
    },
    ...distractors.slice(0, 3),
  ];

  return shuffleWithRng(combined, rng);
}
