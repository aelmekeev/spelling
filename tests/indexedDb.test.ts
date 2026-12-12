import { describe, expect, it } from 'vitest';
import { selectAudioKeysToEvict } from '../src/lib/storage/indexedDb.ts';

describe('IndexedDB audio cache eviction policy', () => {
  it('evicts expired entries first and then oldest entries above maxEntries', () => {
    const now = 1_700_000_000_000;
    const dayMs = 24 * 60 * 60 * 1000;
    const entries = [
      { key: 'expired', createdAt: now - 200 * dayMs },
      { key: 'oldest_valid', createdAt: now - 50 * dayMs },
      { key: 'middle_valid', createdAt: now - 20 * dayMs },
      { key: 'newest_valid', createdAt: now - 1 * dayMs },
    ];

    const evict = selectAudioKeysToEvict(entries, {
      maxEntries: 2,
      maxAgeMs: 180 * dayMs,
      nowMs: now,
    });

    expect(evict).toEqual(['expired', 'oldest_valid']);
  });

  it('evicts nothing when all entries are fresh and within maxEntries', () => {
    const now = 1_700_000_000_000;
    const evict = selectAudioKeysToEvict(
      [
        { key: 'a', createdAt: now - 1000 },
        { key: 'b', createdAt: now - 500 },
      ],
      { maxEntries: 5, maxAgeMs: 10_000, nowMs: now }
    );
    expect(evict).toEqual([]);
  });
});
