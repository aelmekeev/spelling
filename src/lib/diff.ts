export type DiffKind = 'match' | 'wrong' | 'missing' | 'extra';

export interface DiffCell {
  expected?: string;
  actual?: string;
  kind: DiffKind;
}

/**
 * Computes a clean character-level alignment between the child's spelling attempt
 * and the target word using Levenshtein edit backtracing, so feedback highlights
 * the exact letters that were swapped, missed, or added.
 */
export function diffSpelling(attemptRaw: string, targetRaw: string): DiffCell[] {
  const a = attemptRaw.trim().toLowerCase();
  const b = targetRaw.trim().toLowerCase();
  const m = a.length;
  const n = b.length;

  const dp: number[][] = Array.from({ length: m + 1 }, () => Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;

  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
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
    if (i > 0 && j > 0 && a[i - 1] === b[j - 1] && dp[i][j] === dp[i - 1][j - 1]) {
      cells.push({ actual: a[i - 1], expected: b[j - 1], kind: 'match' });
      i -= 1;
      j -= 1;
    } else if (i > 0 && j > 0 && dp[i][j] === dp[i - 1][j - 1] + 1) {
      cells.push({ actual: a[i - 1], expected: b[j - 1], kind: 'wrong' });
      i -= 1;
      j -= 1;
    } else if (j > 0 && dp[i][j] === dp[i][j - 1] + 1) {
      cells.push({ expected: b[j - 1], kind: 'missing' });
      j -= 1;
    } else {
      cells.push({ actual: a[i - 1], kind: 'extra' });
      i -= 1;
    }
  }

  return cells.reverse();
}

export function isSpellingExactMatch(attempt: string, target: string): boolean {
  const norm = (s: string) =>
    s
      .normalize('NFC')
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u2010-\u2014]/g, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  return norm(attempt) === norm(target);
}

/**
 * Replaces the target word inside an example sentence with a blank (`______`)
 * so Spelling Mode can show the sentence as a visual clue without giving away
 * the spelling.
 */
export function maskWordInSentence(sentence: string, word: string): string {
  const escaped = word.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!escaped) return sentence;
  const regex = new RegExp(`\\b${escaped}[a-z]*\\b`, 'gi');
  return sentence.replace(regex, '______');
}
