import type { PartOfSpeech } from '../../shared/validation.ts';
import type { WordEntry } from '../types/word.ts';
import { getWordDefinitions } from './meaningOptions.ts';

export type WordRelationKind = 'synonym' | 'antonym';

export interface SynonymAntonymOption {
  id: string;
  text: string;
  isCorrect: boolean;
  /** Brief context shown only after reveal (e.g. "Opposite meaning" or peer definition) */
  note?: string;
}

export interface SynonymAntonymQuestion {
  relation: WordRelationKind;
  correctAnswer: string;
  options: SynonymAntonymOption[];
}

const FALLBACK_DISTRACTORS: Partial<Record<PartOfSpeech, string[]>> & { other: string[] } = {
  adjective: ['reluctant', 'imminent', 'meticulous', 'resilient', 'fragile', 'swift', 'ancient'],
  verb: ['persevere', 'scrutinise', 'exaggerate', 'accommodate', 'hesitate', 'vanish', 'construct'],
  noun: ['dilemma', 'endeavour', 'sanctuary', 'nuisance', 'horizon', 'harvest', 'voyage'],
  adverb: ['reluctantly', 'swiftly', 'cautiously', 'briefly', 'calmly', 'silently', 'eagerly'],
  other: ['reluctant', 'meticulous', 'endeavour', 'persevere', 'fragile', 'voyage', 'cautiously'],
};

function cleanList(items: string[] | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items ?? []) {
    const trimmed = raw.trim();
    const lower = trimmed.toLowerCase();
    if (!trimmed || seen.has(lower)) continue;
    seen.add(lower);
    out.push(trimmed);
  }
  return out;
}

function shuffleWithRng<T>(items: T[], rng: () => number): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function pickRandom<T>(items: T[], rng: () => number): T {
  const idx = Math.min(items.length - 1, Math.floor(rng() * items.length));
  return items[idx];
}

export function hasSynonymOrAntonym(word: Pick<WordEntry, 'synonyms' | 'antonyms'>): boolean {
  return cleanList(word.synonyms).length > 0 || cleanList(word.antonyms).length > 0;
}

/**
 * Builds a 4-choice 11+ Verbal Reasoning question asking for either the CLOSEST
 * (synonym) or OPPOSITE (antonym) word:
 * - Never places another valid answer of the chosen relation as a distractor
 * - Optionally includes 1 trap from the opposite relation (e.g. an antonym on a
 *   synonym question) to mirror real GL/CEM 11+ papers
 * - Fills remaining distractor slots from notebook peers (preferring same POS)
 *   and built-in UK 11+ fallbacks.
 */
export function buildSynonymAntonymQuestion(
  word: WordEntry,
  allWords: WordEntry[],
  rng: () => number = Math.random
): SynonymAntonymQuestion {
  const targetLower = word.word.trim().toLowerCase();
  const synonyms = cleanList(word.synonyms).filter((s) => s.toLowerCase() !== targetLower);
  const antonyms = cleanList(word.antonyms).filter((a) => a.toLowerCase() !== targetLower);

  let relation: WordRelationKind;
  if (synonyms.length > 0 && antonyms.length > 0) {
    relation = rng() < 0.5 ? 'synonym' : 'antonym';
  } else if (synonyms.length > 0) {
    relation = 'synonym';
  } else {
    relation = 'antonym';
  }

  const validAnswers = relation === 'synonym' ? synonyms : antonyms;
  const oppositePool = relation === 'synonym' ? antonyms : synonyms;
  const correctAnswer = validAnswers.length > 0 ? pickRandom(validAnswers, rng) : word.word;

  // Exclude target word and ALL valid answers of the chosen relation from ever appearing as distractors
  const forbidden = new Set<string>([
    targetLower,
    ...validAnswers.map((v) => v.toLowerCase()),
  ]);

  const distractors: SynonymAntonymOption[] = [];

  // Classic 11+ trap: include 1 word from the opposite relation when available (~70% of questions)
  const validOpposites = oppositePool.filter((o) => !forbidden.has(o.toLowerCase()));
  if (validOpposites.length > 0 && rng() < 0.7) {
    const trap = pickRandom(validOpposites, rng);
    forbidden.add(trap.toLowerCase());
    distractors.push({
      id: 'trap_opposite',
      text: trap,
      isCorrect: false,
      note:
        relation === 'synonym'
          ? `Opposite of “${word.word}”`
          : `Similar in meaning to “${word.word}”`,
    });
  }

  // Also avoid picking notebook peer words that list targetWord as a matching relation
  const peerForbidden = (other: WordEntry): boolean => {
    const otherLower = other.word.trim().toLowerCase();
    if (!otherLower || forbidden.has(otherLower)) return true;
    const otherSyns = cleanList(other.synonyms).map((s) => s.toLowerCase());
    const otherAnts = cleanList(other.antonyms).map((a) => a.toLowerCase());
    if (relation === 'synonym') {
      if (otherSyns.includes(targetLower)) return true;
      if (validAnswers.some((v) => otherSyns.includes(v.toLowerCase()))) return true;
    } else {
      if (otherAnts.includes(targetLower)) return true;
      if (validAnswers.some((v) => otherSyns.includes(v.toLowerCase()))) return true;
    }
    return false;
  };

  const eligiblePeers = allWords.filter((other) => other.id !== word.id && !peerForbidden(other));
  const samePos = shuffleWithRng(
    eligiblePeers.filter(
      (w) => word.partOfSpeech !== 'other' && w.partOfSpeech === word.partOfSpeech
    ),
    rng
  );
  const otherPos = shuffleWithRng(
    eligiblePeers.filter(
      (w) => word.partOfSpeech === 'other' || w.partOfSpeech !== word.partOfSpeech
    ),
    rng
  );

  for (const peer of [...samePos, ...otherPos]) {
    if (distractors.length >= 3) break;
    const lower = peer.word.trim().toLowerCase();
    if (forbidden.has(lower)) continue;
    forbidden.add(lower);
    const peerDefs = getWordDefinitions(peer);
    distractors.push({
      id: `peer_${peer.id}`,
      text: peer.word,
      isCorrect: false,
      note: peerDefs[0] || undefined,
    });
  }

  // Also draw from peer words' own synonyms/antonyms if the notebook is tiny before generic fallbacks
  if (distractors.length < 3) {
    const posFallbacks = FALLBACK_DISTRACTORS[word.partOfSpeech] ?? FALLBACK_DISTRACTORS.other;
    const extraFallbacks = shuffleWithRng(
      [...posFallbacks, ...FALLBACK_DISTRACTORS.other, ...(FALLBACK_DISTRACTORS.adjective ?? [])],
      rng
    );
    for (let i = 0; i < extraFallbacks.length && distractors.length < 3; i += 1) {
      const fb = extraFallbacks[i];
      const lower = fb.toLowerCase();
      if (forbidden.has(lower)) continue;
      forbidden.add(lower);
      distractors.push({
        id: `fb_${i}_${lower}`,
        text: fb,
        isCorrect: false,
      });
    }
  }

  const options = shuffleWithRng<SynonymAntonymOption>(
    [
      {
        id: 'correct',
        text: correctAnswer,
        isCorrect: true,
        note:
          relation === 'synonym'
            ? `Closest in meaning to “${word.word}”`
            : `Opposite in meaning to “${word.word}”`,
      },
      ...distractors.slice(0, 3),
    ],
    rng
  );

  return { relation, correctAnswer, options };
}
