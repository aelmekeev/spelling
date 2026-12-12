import { describe, expect, it } from 'vitest';
import { createStarterWords } from '../src/lib/starterWords.ts';
import {
  buildSynonymAntonymQuestion,
  hasSynonymOrAntonym,
} from '../src/lib/synonymAntonymOptions.ts';

describe('synonymAntonymOptions helper', () => {
  it('builds 4 unique choices for synonym questions, excludes alternate synonyms, and can include an antonym trap', () => {
    const words = createStarterWords();
    const target = words.find((w) => w.word === 'benevolent')!;
    expect(hasSynonymOrAntonym(target)).toBe(true);

    // rng = 0.2 -> picks synonym (<0.5) and includes antonym trap (<0.7)
    const q = buildSynonymAntonymQuestion(target, words, () => 0.2);
    expect(q.relation).toBe('synonym');
    expect(q.options.length).toBe(4);
    expect(q.options.filter((o) => o.isCorrect).length).toBe(1);
    expect(new Set(q.options.map((o) => o.text.toLowerCase())).size).toBe(4);

    // No distractor may match ANY valid synonym or the target word itself
    const synSet = new Set([target.word.toLowerCase(), ...target.synonyms.map((s) => s.toLowerCase())]);
    for (const opt of q.options) {
      if (!opt.isCorrect) {
        expect(synSet.has(opt.text.toLowerCase())).toBe(false);
      }
    }
    // Includes antonym trap from target.antonyms
    expect(q.options.some((o) => o.id === 'trap_opposite')).toBe(true);
  });

  it('builds antonym questions when rng >= 0.5 and falls back gracefully on a single-word notebook', () => {
    const [singleWord] = createStarterWords();
    const q = buildSynonymAntonymQuestion(singleWord, [singleWord], () => 0.8);
    expect(q.relation).toBe('antonym');
    expect(q.options.length).toBe(4);
    expect(q.options.filter((o) => o.isCorrect).length).toBe(1);
    expect(new Set(q.options.map((o) => o.text.toLowerCase())).size).toBe(4);

    const antSet = new Set([
      singleWord.word.toLowerCase(),
      ...singleWord.antonyms.map((a) => a.toLowerCase()),
    ]);
    for (const opt of q.options) {
      if (!opt.isCorrect) {
        expect(antSet.has(opt.text.toLowerCase())).toBe(false);
      }
    }
  });

  it('detects words lacking both synonyms and antonyms', () => {
    expect(hasSynonymOrAntonym({ synonyms: [], antonyms: [] })).toBe(false);
    expect(hasSynonymOrAntonym({ synonyms: ['  '], antonyms: ['cruel'] })).toBe(true);
  });
});
