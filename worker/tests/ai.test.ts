import { afterEach, describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '../src/http.ts';
import { createWorkerHarness, sampleWordPayload } from './helpers/testEnv.ts';

function makeGeminiAudioResponse(pcmBytes: number[] = [1, 2, 3, 4, 5, 6, 7, 8]) {
  const b64 = Buffer.from(pcmBytes).toString('base64');
  return new Response(
    JSON.stringify({
      candidates: [
        {
          content: {
            parts: [{ inlineData: { mimeType: 'audio/L16;rate=24000', data: b64 } }],
          },
        },
      ],
      usageMetadata: { promptTokenCount: 25, candidatesTokenCount: 10 },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

function makeGeminiJsonTextResponse(payload: unknown) {
  return new Response(
    JSON.stringify({
      candidates: [
        {
          content: {
            parts: [{ text: JSON.stringify(payload) }],
          },
        },
      ],
      usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 150 },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

describe('Worker AI routes (TTS v3 cache, legacy v2 promotion, Admin regenerate, enrich & limits)', () => {
  const harnesses: Array<ReturnType<typeof createWorkerHarness>> = [];
  const makeHarness = (overrides?: Parameters<typeof createWorkerHarness>[0]) => {
    const h = createWorkerHarness(overrides);
    harnesses.push(h);
    return h;
  };

  afterEach(() => {
    vi.restoreAllMocks();
    while (harnesses.length > 0) harnesses.pop()?.close();
  });

  it('caches TTS under voice-agnostic v3 R2 key, serves HIT without Gemini, and promotes legacy v2 clips', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      makeGeminiAudioResponse([10, 20, 30, 40])
    );

    const h = makeHarness();
    const student = await h.registerUser('maya', '48291');
    const token = student.data.token!;

    // First call -> MISS, invokes Gemini once, converts PCM16 to WAV, writes v3 key to R2
    const missRes = await h.request('/api/ai/tts', {
      method: 'POST',
      token,
      body: { text: 'benevolent', kind: 'word' },
    });
    expect(missRes.status).toBe(200);
    expect(missRes.headers.get('X-Audio-Cache')).toBe('MISS');
    expect(missRes.headers.get('Content-Type')).toBe('audio/wav');
    const wavBytes = new Uint8Array(await missRes.arrayBuffer());
    expect(String.fromCharCode(...wavBytes.slice(0, 4))).toBe('RIFF');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const v3Hash = await sha256Hex('v3:word:benevolent');
    expect(h.r2Store.has(`tts/v3/${v3Hash}.wav`)).toBe(true);

    // Second call -> HIT from R2 even if GEMINI_API_KEY is removed; Gemini not called again
    h.env.GEMINI_API_KEY = '';
    const hitRes = await h.request('/api/ai/tts', {
      method: 'POST',
      token,
      body: { text: 'BENEVOLENT', kind: 'word' },
    });
    expect(hitRes.status).toBe(200);
    expect(hitRes.headers.get('X-Audio-Cache')).toBe('HIT');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Seed a legacy v2 R2 clip for "resilient" and verify zero-cost read-through promotion to v3
    const legacyHash = await sha256Hex('v2:gemini-3.8-flash-lite-tts:word:Kore:resilient');
    const legacyKey = `tts/${legacyHash}.wav`;
    const legacyClip = new Uint8Array([82, 73, 70, 70, 9, 9, 9, 9]);
    h.r2Store.set(legacyKey, { bytes: legacyClip, contentType: 'audio/wav' });

    const promoted = await h.request('/api/ai/tts', {
      method: 'POST',
      token,
      body: { text: 'resilient', kind: 'word' },
    });
    expect(promoted.status).toBe(200);
    expect(promoted.headers.get('X-Audio-Cache')).toBe('HIT');
    expect(new Uint8Array(await promoted.arrayBuffer())).toEqual(legacyClip);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const promotedV3Hash = await sha256Hex('v3:word:resilient');
    expect(h.r2Store.has(`tts/v3/${promotedV3Hash}.wav`)).toBe(true);
  });

  it('restricts /api/ai/tts/regenerate to Admin, purges v3 + legacy v2 R2 keys, and bumps audioVersion', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      makeGeminiAudioResponse([99, 98, 97, 96])
    );

    const h = makeHarness();
    const adminToken = await h.loginAdmin();
    const student = await h.registerUser('maya', '48291');
    const studentToken = student.data.token!;

    // Student gets 403
    const forbidden = await h.json('/api/ai/tts/regenerate', {
      method: 'POST',
      token: studentToken,
      body: { text: 'terrify', kind: 'word' },
    });
    expect(forbidden.status).toBe(403);

    // Admin seeds common word + student links to it
    const cw = await h.json<{ word: { id: string } }>('/api/common-words', {
      method: 'POST',
      token: adminToken,
      body: sampleWordPayload('terrify'),
    });
    const commonId = cw.data.word.id;
    await h.json('/api/words', {
      method: 'POST',
      token: studentToken,
      body: { ...sampleWordPayload('terrify'), commonWordId: commonId },
    });

    // Put stale v3 and legacy v2 entries in R2
    const v3Key = `tts/v3/${await sha256Hex('v3:word:terrify')}.wav`;
    const legacyV2Key = `tts/${await sha256Hex('v2:gemini-3.8-flash-lite-tts:word:Kore:terrify')}.wav`;
    h.r2Store.set(v3Key, { bytes: new Uint8Array([1, 1, 1]), contentType: 'audio/wav' });
    h.r2Store.set(legacyV2Key, { bytes: new Uint8Array([2, 2, 2]), contentType: 'audio/wav' });

    // Admin regenerates audio
    const regen = await h.request('/api/ai/tts/regenerate', {
      method: 'POST',
      token: adminToken,
      body: { text: 'terrify', kind: 'word', commonWordId: commonId },
    });
    expect(regen.status).toBe(200);
    expect(regen.headers.get('X-Audio-Cache')).toBe('REGENERATED');
    expect(regen.headers.get('X-Audio-Version')).toBe('2');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Legacy v2 key purged; v3 key overwritten with fresh RIFF WAV
    expect(h.r2Store.has(legacyV2Key)).toBe(false);
    expect(String.fromCharCode(...h.r2Store.get(v3Key)!.bytes.slice(0, 4))).toBe('RIFF');

    // Student's GET /api/words now reports audioVersion: 2 so IndexedDB busts automatically
    const words = await h.json<{ words: Array<{ word: string; audioVersion: number }> }>(
      '/api/words',
      { token: studentToken }
    );
    expect(words.data.words[0]).toMatchObject({ word: 'terrify', audioVersion: 2 });
  });

  it('enriches valid words, returns 422 for gibberish, and enforces kill-switch & daily AI caps', async () => {
    const h = makeHarness({ AI_MAX_DAILY_REQUESTS: '2' });
    const student = await h.registerUser('maya', '48291');
    const token = student.data.token!;

    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        makeGeminiJsonTextResponse({
          isValidWord: true,
          suggestedCorrection: '',
          invalidReason: '',
          word: 'benevolent',
          partOfSpeech: 'adjective',
          syllables: 'be·nev·o·lent',
          definition: 'Kind and generous towards others.',
          definitions: [
            'Kind and generous towards others.',
            'Showing goodwill and a desire to help.',
            'Warm-hearted and caring in nature.',
          ],
          exampleSentences: ['The benevolent host welcomed every guest.'],
          distractors: ['Extremely noisy in a crowd.', 'Moved rapidly downhill.', 'Made of stiff metal.'],
          synonyms: ['kind'],
          antonyms: ['cruel'],
          spellingTip: 'ben-ev-o-lent',
        })
      )
      .mockResolvedValueOnce(
        makeGeminiJsonTextResponse({
          isValidWord: false,
          suggestedCorrection: '',
          invalidReason: 'Not a real English word.',
          word: 'asdfqwer',
          partOfSpeech: 'other',
          definition: '',
        })
      );

    // 1st enrich -> 200 with 3 definitions
    const ok = await h.json<{ word: string; definitions: string[] }>('/api/ai/enrich', {
      method: 'POST',
      token,
      body: { word: 'benevolent' },
    });
    expect(ok.status).toBe(200);
    expect(ok.data.word).toBe('benevolent');
    expect(ok.data.definitions.length).toBe(3);

    // 2nd enrich -> 422 invalid word (still counts against daily quota)
    const bad = await h.json<{ error: string }>('/api/ai/enrich', {
      method: 'POST',
      token,
      body: { word: 'asdfqwer' },
    });
    expect(bad.status).toBe(422);

    // 3rd enrich hits AI_MAX_DAILY_REQUESTS=2 -> 429
    const capped = await h.json<{ error: string }>('/api/ai/enrich', {
      method: 'POST',
      token,
      body: { word: 'resilient' },
    });
    expect(capped.status).toBe(429);

    // Separate harness with AI_DISABLED=true blocks immediately
    const disabled = makeHarness({ AI_DISABLED: 'true' });
    const s2 = await disabled.registerUser('liam', '12345');
    const blocked = await disabled.json<{ error: string }>('/api/ai/enrich', {
      method: 'POST',
      token: s2.data.token!,
      body: { word: 'resilient' },
    });
    expect(blocked.status).toBe(429);
    expect(blocked.data.error).toContain('disabled');
  });

  it('enforces atomic per-IP AI burst rate limits and resets after window expiry', async () => {
    const h = makeHarness({ AI_RATE_LIMIT_PER_10M: '2' });
    const student = await h.registerUser('maya', '48291');
    const token = student.data.token!;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      makeGeminiAudioResponse([1, 2, 3, 4])
    );

    // 2 uncached TTS requests succeed within burst window
    expect(
      (
        await h.request('/api/ai/tts', {
          method: 'POST',
          token,
          ip: '203.0.113.50',
          body: { text: 'wordone', kind: 'word' },
        })
      ).status
    ).toBe(200);
    expect(
      (
        await h.request('/api/ai/tts', {
          method: 'POST',
          token,
          ip: '203.0.113.50',
          body: { text: 'wordtwo', kind: 'word' },
        })
      ).status
    ).toBe(200);

    // 3rd request from same IP hits atomic burst cap (429)
    const burstBlocked = await h.json<{ error: string }>('/api/ai/tts', {
      method: 'POST',
      token,
      ip: '203.0.113.50',
      body: { text: 'wordthree', kind: 'word' },
    });
    expect(burstBlocked.status).toBe(429);
    expect(burstBlocked.data.error).toContain('Short-term Gemini safety limit');

    // Backdate window_start by 11 minutes -> next request atomically resets counter and succeeds
    h.rawDb
      .prepare('UPDATE rate_limits SET window_start = window_start - ? WHERE bucket_key = ?')
      .run(11 * 60 * 1000, 'ai:203.0.113.50');

    expect(
      (
        await h.request('/api/ai/tts', {
          method: 'POST',
          token,
          ip: '203.0.113.50',
          body: { text: 'wordthree', kind: 'word' },
        })
      ).status
    ).toBe(200);
  });
});
