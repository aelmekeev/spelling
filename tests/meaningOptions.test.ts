import { describe, expect, it } from 'vitest';
import { buildMeaningChoices } from '../src/lib/meaningOptions.ts';
import { createStarterWords } from '../src/lib/starterWords.ts';

describe('meaning mode option builder with unmastered peer words', () => {
  it('mixes 0, 1, or 2 unmastered peer definitions while excluding mastered words and synonyms', () => {
    const words = createStarterWords();
    // Mark "reluctant" as mastered (box 3) so it should NOT be picked as an unmastered peer
    const mastered = words.find((w) => w.word === 'reluctant')!;
    mastered.progress.meaning.box = 3;

    const target = words.find((w) => w.word === 'benevolent')!;
    // Add "imminent" as a fake synonym to verify synonym exclusion works
    const targetWithSyn = { ...target, synonyms: [...target.synonyms, 'imminent'] };
    const pool = words.map((w) => (w.id === target.id ? targetWithSyn : w));

    // rng() = 0.0 -> 0 unmastered peers
    const zeroPeers = buildMeaningChoices(targetWithSyn, pool, () => 0.0);
    expect(zeroPeers.length).toBe(4);
    expect(zeroPeers.filter((o) => o.isCorrect).length).toBe(1);
    expect(zeroPeers.filter((o) => Boolean(o.sourceWord)).length).toBe(0);

    // rng() = 0.5 -> 1 unmastered peer (prefers matching adjective: "mischievous", skips mastered "reluctant" & synonym "imminent")
    const onePeer = buildMeaningChoices(targetWithSyn, pool, () => 0.5);
    expect(onePeer.length).toBe(4);
    const peer1 = onePeer.filter((o) => Boolean(o.sourceWord));
    expect(peer1.length).toBe(1);
    expect(peer1[0].sourceWord).toBe('mischievous');

    // rng() = 0.9 -> 2 unmastered peers (1 same-POS adjective + 1 other unmastered word; never mastered "reluctant" or synonym "imminent")
    const twoPeers = buildMeaningChoices(targetWithSyn, pool, () => 0.9);
    expect(twoPeers.length).toBe(4);
    const peers2 = twoPeers.filter((o) => Boolean(o.sourceWord));
    expect(peers2.length).toBe(2);
    expect(peers2.some((p) => p.sourceWord === 'reluctant')).toBe(false);
    expect(peers2.some((p) => p.sourceWord === 'imminent')).toBe(false);
  });

  it('picks randomly across multiple definitions and never places alternate valid definitions as distractors', () => {
    const words = createStarterWords();
    const target = words.find((w) => w.word === 'benevolent')!;
    expect(target.definitions.length).toBe(3);

    // Inject one of target's own alternate definitions into distractors to confirm it gets excluded
    const targetWithOverlap = {
      ...target,
      distractors: [target.definitions[1], ...target.distractors],
    };

    const optFirst = buildMeaningChoices(targetWithOverlap, words, () => 0.0);
    const optLast = buildMeaningChoices(targetWithOverlap, words, () => 0.99);
    const correctFirst = optFirst.find((o) => o.isCorrect)!;
    const correctLast = optLast.find((o) => o.isCorrect)!;

    expect(correctFirst.text).toBe(target.definitions[0]);
    expect(correctLast.text).toBe(target.definitions[2]);
    // None of the distractors in either question may match ANY of target's 3 valid definitions
    const validLower = new Set(target.definitions.map((d) => d.toLowerCase()));
    for (const o of [...optFirst, ...optLast]) {
      if (!o.isCorrect) {
        expect(validLower.has(o.text.toLowerCase())).toBe(false);
      }
    }
  });
});
