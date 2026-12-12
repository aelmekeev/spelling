import { describe, expect, it } from 'vitest';
import { buildClozeWordChoices, pickClozeSentence } from '../src/lib/clozeOptions.ts';
import { createStarterWords } from '../src/lib/starterWords.ts';

describe('clozeOptions helper', () => {
  it('builds 4 unique word choices preferring matching part of speech and skipping synonyms', () => {
    const words = createStarterWords();
    const target = words.find((w) => w.word === 'benevolent')!;
    const targetWithSyn = { ...target, synonyms: [...target.synonyms, 'reluctant'] };
    const pool = words.map((w) => (w.id === target.id ? targetWithSyn : w));

    const choices = buildClozeWordChoices(targetWithSyn, pool, () => 0.25);
    expect(choices.length).toBe(4);
    expect(choices.filter((c) => c.isCorrect).map((c) => c.word)).toEqual(['benevolent']);
    expect(choices.some((c) => c.word === 'reluctant')).toBe(false);
    expect(new Set(choices.map((c) => c.word.toLowerCase())).size).toBe(4);
  });

  it('tops up from built-in UK 11+ fallbacks when the notebook has fewer than 4 words', () => {
    const [singleWord] = createStarterWords();
    const choices = buildClozeWordChoices(singleWord, [singleWord], () => 0.5);
    expect(choices.length).toBe(4);
    expect(choices.filter((c) => c.isCorrect).length).toBe(1);
    expect(new Set(choices.map((c) => c.word.toLowerCase())).size).toBe(4);
  });

  it('picks a maskable example sentence when available', () => {
    const sentence = pickClozeSentence(
      {
        word: 'benevolent',
        exampleSentences: [
          'A completely unrelated line.',
          'The benevolent teacher stayed after school to help.',
        ],
      },
      () => 0
    );
    expect(sentence).toBe('The benevolent teacher stayed after school to help.');
  });
});
