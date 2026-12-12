import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeTtsCacheKey, prewarmWordListAudio } from '../src/lib/audio.ts';
import { fetchTtsAudio, isAiAvailable } from '../src/lib/storage/adapter.ts';
import { idbGetAudio, idbPutAudio } from '../src/lib/storage/indexedDb.ts';
import { DEFAULT_SETTINGS } from '../src/types/word.ts';

vi.mock('../src/lib/storage/adapter.ts', () => ({
  fetchTtsAudio: vi.fn(),
  isAiAvailable: vi.fn(() => true),
  regenerateRemoteTtsAudio: vi.fn(),
}));

vi.mock('../src/lib/storage/indexedDb.ts', () => ({
  idbGetAudio: vi.fn(),
  idbPutAudio: vi.fn(async () => {}),
  idbDeleteAudio: vi.fn(async () => {}),
}));

function makeFakeWavBlob(size = 128): Blob {
  return new Blob([new Uint8Array(size)], { type: 'audio/wav' });
}

describe('audio TTS cache key & word-only pre-warming', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isAiAvailable).mockReturnValue(true);
    vi.mocked(idbGetAudio).mockResolvedValue(null);
    vi.mocked(fetchTtsAudio).mockResolvedValue(makeFakeWavBlob());
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('uses voice- and model-agnostic v3 TTS cache keys and versions regenerated audio cleanly', () => {
    const v1 = makeTtsCacheKey('  Terrify ', 'word');
    expect(v1).toBe('v3:word:terrify');
    expect(makeTtsCacheKey('terrify', 'word', 1)).toBe(v1);

    const v2 = makeTtsCacheKey('terrify', 'word', 2);
    expect(v2).toBe('v3:word:terrify:r2');
    expect(v2).not.toBe(v1);
  });

  it('pre-warms word-only audio, skips already-cached clips, and deduplicates targets', async () => {
    const cachedBlob = makeFakeWavBlob();
    vi.mocked(idbGetAudio).mockImplementation(async (key) =>
      key === 'v3:word:benevolent' ? cachedBlob : null
    );

    const settings = {
      ...DEFAULT_SETTINGS,
      backendMode: 'remote-server' as const,
      ttsProvider: 'gemini-with-fallback' as const,
    };

    const result = await prewarmWordListAudio(
      [
        { word: 'benevolent' },
        { word: 'resilient' },
        { word: 'RESILIENT' }, // duplicate -> skipped
        { word: 'terrify', audioVersion: 2 },
      ],
      settings
    );

    expect(result).toEqual({
      completed: 3,
      total: 3,
      downloaded: 2,
      alreadyCached: 1,
      failed: 0,
    });

    // Only uncached words fetched, strictly with kind: 'word'
    expect(fetchTtsAudio).toHaveBeenCalledTimes(2);
    expect(fetchTtsAudio).toHaveBeenNthCalledWith(
      1,
      settings,
      expect.objectContaining({ text: 'resilient', kind: 'word' })
    );
    expect(fetchTtsAudio).toHaveBeenNthCalledWith(
      2,
      settings,
      expect.objectContaining({ text: 'terrify', kind: 'word' })
    );
    expect(idbPutAudio).toHaveBeenCalledWith('v3:word:resilient', expect.any(Blob));
    expect(idbPutAudio).toHaveBeenCalledWith('v3:word:terrify:r2', expect.any(Blob));
  });

  it('deduplicates concurrent in-flight fetches for the same word', async () => {
    let resolveFetch!: (blob: Blob) => void;
    vi.mocked(fetchTtsAudio).mockImplementation(
      () =>
        new Promise<Blob>((resolve) => {
          resolveFetch = resolve;
        })
    );

    const settings = {
      ...DEFAULT_SETTINGS,
      backendMode: 'remote-server' as const,
      ttsProvider: 'gemini-with-fallback' as const,
    };

    const p1 = prewarmWordListAudio([{ word: 'ephemeral' }], settings);
    const p2 = prewarmWordListAudio([{ word: 'ephemeral' }], settings);

    // Wait for both calls to finish IndexedDB checks and enter the shared in-flight fetch
    await vi.waitFor(() => {
      expect(fetchTtsAudio).toHaveBeenCalledTimes(1);
    });
    resolveFetch(makeFakeWavBlob());

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.downloaded).toBe(1);
    expect(r2.downloaded).toBe(1);
    expect(fetchTtsAudio).toHaveBeenCalledTimes(1);
  });

  it('stops early on rate-limit errors, respects AbortSignal, and skips in browser-only voice mode', async () => {
    const settings = {
      ...DEFAULT_SETTINGS,
      backendMode: 'remote-server' as const,
      ttsProvider: 'gemini-with-fallback' as const,
    };

    vi.mocked(fetchTtsAudio).mockRejectedValueOnce(new Error('429 Short-term Gemini safety limit reached'));
    const rateLimited = await prewarmWordListAudio(
      [{ word: 'one' }, { word: 'two' }, { word: 'three' }],
      settings
    );
    expect(rateLimited.failed).toBe(1);
    expect(rateLimited.stoppedReason).toContain('429');
    expect(fetchTtsAudio).toHaveBeenCalledTimes(1);

    // Aborted signal stops immediately without fetching
    vi.clearAllMocks();
    const controller = new AbortController();
    controller.abort();
    const aborted = await prewarmWordListAudio([{ word: 'one' }], settings, {
      signal: controller.signal,
    });
    expect(aborted.stoppedReason).toBe('cancelled');
    expect(fetchTtsAudio).not.toHaveBeenCalled();

    // Browser-only voice mode does nothing
    const browserOnly = await prewarmWordListAudio([{ word: 'one' }], {
      ...settings,
      ttsProvider: 'browser-only',
    });
    expect(browserOnly.total).toBe(0);
    expect(fetchTtsAudio).not.toHaveBeenCalled();
  });
});
