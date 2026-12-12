export type DiffKind = 'match' | 'wrong' | 'missing' | 'extra';

export interface DiffCell {
  expected?: string;
  actual?: string;
  kind: DiffKind;
}

/**
 * Strips combining diacritical marks (e.g. "crèche" -> "creche", "café" -> "cafe")
 * so UK 11+ loanwords can be spelled and searched cleanly on standard A-Z keyboards
 * without leaking accented-key hints.
 */
export function stripDiacritics(raw: string): string {
  return raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC');
}

function normalizeBaseText(raw: string): string {
  return stripDiacritics(raw)
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2010-\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function normalizeDisplayText(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2010-\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Computes a clean character-level alignment between the child's spelling attempt
 * and the target word using Levenshtein edit backtracing, so feedback highlights
 * the exact letters that were swapped, missed, or added.
 * Diacritic differences (e.g. "e" vs "è") are treated as matches.
 */
export function diffSpelling(attemptRaw: string, targetRaw: string): DiffCell[] {
  const aDisplay = [...normalizeDisplayText(attemptRaw)];
  const bDisplay = [...normalizeDisplayText(targetRaw)];
  const aBase = aDisplay.map((ch) => stripDiacritics(ch));
  const bBase = bDisplay.map((ch) => stripDiacritics(ch));
  const m = aDisplay.length;
  const n = bDisplay.length;

  const dp: number[][] = Array.from({ length: m + 1 }, () => Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;

  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = aBase[i - 1] === bBase[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1, // extra char in attempt
        dp[i][j - 1] + 1, // missing char from target
        dp[i - 1][j - 1] + cost // match or substitution
      );
    }
  }

  const cells: DiffCell[] = [];
  let i = m;
  let j = n;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && aBase[i - 1] === bBase[j - 1] && dp[i][j] === dp[i - 1][j - 1]) {
      cells.push({ actual: aDisplay[i - 1], expected: bDisplay[j - 1], kind: 'match' });
      i -= 1;
      j -= 1;
    } else if (i > 0 && j > 0 && dp[i][j] === dp[i - 1][j - 1] + 1) {
      cells.push({ actual: aDisplay[i - 1], expected: bDisplay[j - 1], kind: 'wrong' });
      i -= 1;
      j -= 1;
    } else if (j > 0 && dp[i][j] === dp[i][j - 1] + 1) {
      cells.push({ expected: bDisplay[j - 1], kind: 'missing' });
      j -= 1;
    } else {
      cells.push({ actual: aDisplay[i - 1], kind: 'extra' });
      i -= 1;
    }
  }

  return cells.reverse();
}

export function isSpellingExactMatch(attempt: string, target: string): boolean {
  return normalizeBaseText(attempt) === normalizeBaseText(target);
}

/**
 * Replaces the target word inside an example sentence with a blank (`______`)
 * so Spelling Mode can show the sentence as a visual clue without giving away
 * the spelling. Handles accented/diacritic words (e.g. "crèche", "café", "éclair").
 */
export function maskWordInSentence(sentence: string, word: string): string {
  const baseWord = stripDiacritics(word).trim();
  if (!baseWord) return sentence;
  const pattern = [...baseWord]
    .map((ch) => {
      const esc = ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return /[\p{L}]/u.test(ch) ? `${esc}[\\u0300-\\u036f]*` : esc;
    })
    .join('');
  const nfdSentence = sentence.normalize('NFD');
  const regex = new RegExp(
    `(?<![\\p{L}\\p{N}_\\u0300-\\u036f])${pattern}[\\p{L}\\u0300-\\u036f]*(?![\\p{L}\\p{N}_\\u0300-\\u036f])`,
    'giu'
  );
  return nfdSentence.replace(regex, '______').normalize('NFC');
}
