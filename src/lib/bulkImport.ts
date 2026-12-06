import { validateWordText } from '../../shared/validation.ts';

export interface ParsedBulkWords {
  valid: string[];
  invalid: Array<{ raw: string; error: string }>;
}

/**
 * Parses a comma-separated and/or newline-separated word list,
 * stripping optional bullet/numbering prefixes, validating each word,
 * and deduplicating case-insensitively while preserving input order.
 */
export function parseBulkWordsInput(rawInput: string): ParsedBulkWords {
  const parts = rawInput.split(/[,\r\n]+/);
  const seen = new Set<string>();
  const valid: string[] = [];
  const invalid: Array<{ raw: string; error: string }> = [];

  for (const part of parts) {
    const stripped = part.replace(/^\s*(?:\d+[.)]\s+|[-*•]\s+)/, '').trim();
    if (!stripped) continue;

    const checked = validateWordText(stripped);
    if (!checked.ok) {
      invalid.push({ raw: stripped, error: checked.error });
      continue;
    }

    const key = checked.value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    valid.push(checked.value);
  }

  return { valid, invalid };
}

/**
 * Executes an async operation with up to `maxRetries` retries (total `1 + maxRetries` attempts).
 * Non-transient errors (e.g. HTTP 422 invalid/misspelled word, 400, 401, 402, 403) skip retries.
 */
export async function runWithRetries<T>(
  operation: (attempt: number, maxAttempts: number) => Promise<T>,
  maxRetries = 2,
  baseDelayMs = 900,
  shouldRetry: (err: unknown) => boolean = defaultShouldRetry
): Promise<T> {
  const maxAttempts = 1 + Math.max(0, maxRetries);
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation(attempt, maxAttempts);
    } catch (err) {
      lastError = err;
      if (!shouldRetry(err)) {
        break;
      }
      if (attempt < maxAttempts && baseDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, baseDelayMs * attempt));
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Operation failed.');
}

function defaultShouldRetry(err: unknown): boolean {
  const status =
    err && typeof err === 'object' && 'status' in err
      ? Number((err as { status?: number }).status)
      : undefined;
  // Do not waste extra Gemini calls retrying non-existent/misspelled words, bad requests, or auth/billing blocks
  if (status && [400, 401, 402, 403, 422].includes(status)) {
    return false;
  }
  return true;
}
