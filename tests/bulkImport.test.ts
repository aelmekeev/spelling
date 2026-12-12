import { describe, expect, it } from 'vitest';
import { parseBulkWordsInput, runWithRetries } from '../src/lib/bulkImport.ts';

describe('admin bulk word import & retry helper', () => {
  it('parses comma/newline lists, strips bullets/numbers, deduplicates, and separates invalid entries', () => {
    const parsed = parseBulkWordsInput(
      '1. benevolent, ephemeral\n- self-conscious\nBenevolent, <bad>, o’clock\n\n2) meticulous'
    );
    expect(parsed.valid).toEqual(['benevolent', 'ephemeral', 'self-conscious', "o'clock", 'meticulous']);
    expect(parsed.invalid.length).toBe(1);
    expect(parsed.invalid[0].raw).toBe('<bad>');
  });

  it('retries failed operations up to 2 times (3 total attempts) before failing', async () => {
    let calls = 0;
    const okOnThird = await runWithRetries(
      async (attempt) => {
        calls += 1;
        if (attempt < 3) throw new Error(`transient ${attempt}`);
        return 'done';
      },
      2,
      0
    );
    expect(okOnThird).toBe('done');
    expect(calls).toBe(3);

    let failCalls = 0;
    await expect(
      runWithRetries(
        async () => {
          failCalls += 1;
          throw new Error('always fails');
        },
        2,
        0
      )
    ).rejects.toThrow('always fails');
    expect(failCalls).toBe(3);

    // Non-transient HTTP 422 (invalid/non-existent word) must NOT burn extra retries
    let nonRetryCalls = 0;
    await expect(
      runWithRetries(
        async () => {
          nonRetryCalls += 1;
          const err = new Error('Not a real word') as Error & { status?: number };
          err.status = 422;
          throw err;
        },
        2,
        0
      )
    ).rejects.toThrow('Not a real word');
    expect(nonRetryCalls).toBe(1);
  });
});
