import { describe, expect, it } from 'vitest';
import { diffSpelling, isSpellingExactMatch, maskWordInSentence } from '../src/lib/diff.ts';

describe('spelling diff & sentence masking', () => {
  it('identifies swapped, missing, and extra letters clearly', () => {
    const cells = diffSpelling('acomodate', 'accommodate');
    const missingChars = cells.filter((c) => c.kind === 'missing').map((c) => c.expected);
    expect(missingChars).toEqual(['c', 'm']);
  });

  it('matches spelling case-insensitively and normalises apostrophes', () => {
    expect(isSpellingExactMatch("O'Clock", 'o’clock')).toBe(true);
    expect(isSpellingExactMatch('recieve', 'receive')).toBe(false);
  });

  it('masks target word inside example sentences', () => {
    const masked = maskWordInSentence(
      'The benevolent neighbour left apples on the step.',
      'benevolent'
    );
    expect(masked).toBe('The ______ neighbour left apples on the step.');
  });

  it('accepts plain A-Z equivalents for accented loanwords in match, diff, and sentence masking', () => {
    expect(isSpellingExactMatch('creche', 'crèche')).toBe(true);
    expect(isSpellingExactMatch('crèche', 'crèche')).toBe(true);
    expect(isSpellingExactMatch('cafe', 'café')).toBe(true);
    expect(isSpellingExactMatch('naive', 'naïve')).toBe(true);
    expect(isSpellingExactMatch('facade', 'façade')).toBe(true);

    // Partial misspelling should not penalise 'e' vs 'è'
    const cells = diffSpelling('crech', 'crèche');
    expect(cells.filter((c) => c.kind === 'wrong')).toEqual([]);
    expect(cells.filter((c) => c.kind === 'missing').map((c) => c.expected)).toEqual(['e']);

    // Sentence masking handles accented starts, middles, and endings
    expect(maskWordInSentence('The toddler stayed at the crèche.', 'crèche')).toBe(
      'The toddler stayed at the ______.'
    );
    expect(maskWordInSentence('She ordered an éclair at the café.', 'café')).toBe(
      'She ordered an éclair at the ______.'
    );
    expect(maskWordInSentence('She ordered an éclair at the café.', 'éclair')).toBe(
      'She ordered an ______ at the café.'
    );
  });
});
