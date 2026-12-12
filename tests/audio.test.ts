import { describe, expect, it } from 'vitest';
import { makeTtsCacheKey } from '../src/lib/audio.ts';

describe('audio TTS cache key builder', () => {
  it('uses voice- and model-agnostic v3 TTS cache keys and versions regenerated audio cleanly', () => {
    const v1 = makeTtsCacheKey('  Terrify ', 'word');
    expect(v1).toBe('v3:word:terrify');
    expect(makeTtsCacheKey('terrify', 'word', 1)).toBe(v1);

    const v2 = makeTtsCacheKey('terrify', 'word', 2);
    expect(v2).toBe('v3:word:terrify:r2');
    expect(v2).not.toBe(v1);
  });
});
