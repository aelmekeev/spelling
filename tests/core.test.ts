import { describe, expect, it } from 'vitest';
import {
  hashPin,
  isReservedUsername,
  signSessionToken,
  validateFiveDigitPin,
  validateUsername,
  verifyPin,
  verifySessionToken,
} from '../shared/auth.ts';
import {
  applyUsageToBucket,
  checkAiBudget,
  emptyBucket,
  estimateCallCostUsd,
  extractTokenUsage,
  normalizeLimitsConfig,
} from '../shared/aiLimits.ts';
import {
  defaultWordProgress,
  validateEnrichmentResponse,
  validateExplainRequest,
  validateTtsRequest,
  validateWordPayload,
  validateWordText,
} from '../shared/validation.ts';
import { pcm16ToWav } from '../shared/wav.ts';
import { diffSpelling, isSpellingExactMatch, maskWordInSentence } from '../src/lib/diff.ts';
import { buildMeaningChoices } from '../src/lib/meaningOptions.ts';
import { buildPracticeSession, updateWordProgressForMode } from '../src/lib/spacedRepetition.ts';
import { createStarterWords } from '../src/lib/starterWords.ts';

describe('validation & input security', () => {
  it('accepts valid UK 11+ words including hyphens and apostrophes', () => {
    expect(validateWordText('benevolent')).toEqual({ ok: true, value: 'benevolent' });
    expect(validateWordText('self-conscious')).toEqual({ ok: true, value: 'self-conscious' });
    expect(validateWordText('o’clock')).toEqual({ ok: true, value: "o'clock" });
  });

  it('rejects HTML/script injection and malformed words', () => {
    expect(validateWordText('<script>alert(1)</script>').ok).toBe(false);
    expect(validateWordText('word; DROP TABLE words').ok).toBe(false);
    expect(validateWordText('   ').ok).toBe(false);
    expect(validateWordText('a'.repeat(65)).ok).toBe(false);
  });

  it('sanitises payload fields and strips duplicate distractors matching definition', () => {
    const res = validateWordPayload({
      word: 'resilient',
      partOfSpeech: 'adjective',
      definition: 'Able to recover <b>quickly</b> from setbacks.',
      distractors: [
        'Able to recover quickly from setbacks.',
        'Easily broken under slight pressure.',
        'Easily broken under slight pressure.',
      ],
      tags: ['Week 1', 'week 1', '<b>Bad</b>'],
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.definition).toBe('Able to recover quickly from setbacks.');
      expect(res.value.distractors).toEqual(['Easily broken under slight pressure.']);
      expect(res.value.tags).toEqual(['Week 1', 'Bad']);
    }
  });

  it('validates audio MIME allowlist and rejects invalid base64 in Explain mode', () => {
    const badMime = validateExplainRequest({
      word: 'benevolent',
      definition: 'Kind',
      mimeType: 'text/html',
      audioBase64: 'A'.repeat(64),
    });
    expect(badMime.ok).toBe(false);

    const okCodec = validateExplainRequest({
      word: 'benevolent',
      definition: 'Kind',
      mimeType: 'audio/webm;codecs=opus',
      audioBase64: 'AAAA'.repeat(16),
    });
    expect(okCodec.ok).toBe(true);
    if (okCodec.ok) {
      expect(okCodec.value.mimeType).toBe('audio/webm');
    }
  });

  it('enforces TTS allowlist and validates AI enrichment output bounds', () => {
    const tts = validateTtsRequest({ text: 'accommodate', kind: 'word', voice: 'InvalidVoice' });
    expect(tts.ok).toBe(true);
    if (tts.ok) expect(tts.value.voice).toBe('Kore');

    const enriched = validateEnrichmentResponse(
      {
        word: 'accommodate',
        partOfSpeech: 'verb',
        definition: 'To provide room for someone.',
        exampleSentences: ['The hall can accommodate everyone.'],
        distractors: ['To refuse entry to visitors.'],
      },
      'accommodate'
    );
    expect(enriched.ok).toBe(true);
  });
});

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
});

describe('spaced repetition', () => {
  it('tracks spelling and meaning mastery independently', () => {
    const start = defaultWordProgress('2026-12-05T10:00:00.000Z');
    const afterSpelling = updateWordProgressForMode(
      start,
      'spelling',
      'correct',
      new Date('2026-12-05T10:00:00.000Z')
    );
    expect(afterSpelling.spelling.box).toBe(1);
    expect(afterSpelling.meaning.box).toBe(0);

    const afterMiss = updateWordProgressForMode(
      afterSpelling,
      'spelling',
      'incorrect',
      new Date('2026-12-06T10:00:00.000Z')
    );
    expect(afterMiss.spelling.box).toBe(0);
    expect(afterMiss.spelling.streak).toBe(0);
  });

  it('builds a session respecting count and tag filter', () => {
    const words = createStarterWords();
    const cards = buildPracticeSession({
      words,
      mode: 'spelling',
      count: 3,
      tagFilter: 'Tricky Spelling',
    });
    expect(cards.length).toBe(3);
    expect(cards.every((c) => c.word.tags.includes('Tricky Spelling'))).toBe(true);
  });
});

describe('pcm16ToWav', () => {
  it('produces a valid 44-byte RIFF/WAVE header around PCM data', () => {
    const pcm = new Uint8Array([0, 0, 1, 0, 2, 0, 3, 0]);
    const wav = pcm16ToWav(pcm, 24000, 1);
    expect(wav.byteLength).toBe(44 + pcm.byteLength);
    const riff = String.fromCharCode(...wav.slice(0, 4));
    const wave = String.fromCharCode(...wav.slice(8, 12));
    expect(riff).toBe('RIFF');
    expect(wave).toBe('WAVE');
    const view = new DataView(wav.buffer);
    expect(view.getUint32(24, true)).toBe(24000);
    expect(view.getUint32(40, true)).toBe(8);
  });
});

describe('Gemini AI usage limits & cost protection', () => {
  const cfg = normalizeLimitsConfig({
    enabled: true,
    burstWindowMinutes: 10,
    maxRequestsPerBurstWindow: 3,
    perDay: {
      totalRequests: 10,
      enrichRequests: 2,
      ttsRequests: 5,
      explainRequests: 4,
      estimatedTokens: 50000,
    },
    perMonth: {
      totalRequests: 100,
      estimatedTokens: 500000,
      estimatedCostUsd: 1.0,
    },
    pricingUsdPer1M: {
      inputTokens: 0.25,
      outputTokens: 1.5,
      ttsRequestFlatUsd: 0.002,
    },
  });

  const makeSnap = (overrides?: Partial<ReturnType<typeof emptyBucket>>) => ({
    dayKey: '2026-12-05',
    monthKey: '2026-12',
    day: { ...emptyBucket(), ...overrides },
    month: { ...emptyBucket(), ...overrides },
    recentTimestamps: [] as number[],
  });

  it('blocks immediately when kill-switch enabled=false', () => {
    const res = checkAiBudget({ ...cfg, enabled: false }, makeSnap(), 'enrich');
    expect(res.allowed).toBe(false);
    expect(res.reason).toContain('disabled');
  });

  it('enforces short-term burst window cap', () => {
    const now = 1_700_000_000_000;
    const snap = makeSnap();
    snap.recentTimestamps = [now - 1000, now - 2000, now - 3000];
    const blocked = checkAiBudget(cfg, snap, 'tts', now);
    expect(blocked.allowed).toBe(false);

    // Older timestamps outside 10-minute window are ignored
    snap.recentTimestamps = [now - 11 * 60 * 1000, now - 12 * 60 * 1000, now - 13 * 60 * 1000];
    expect(checkAiBudget(cfg, snap, 'tts', now).allowed).toBe(true);
  });

  it('enforces per-feature daily cap and monthly USD cost cap', () => {
    const enrichFull = checkAiBudget(cfg, makeSnap({ enrichRequests: 2 }), 'enrich');
    expect(enrichFull.allowed).toBe(false);
    // TTS is still allowed even if enrich cap is reached
    expect(checkAiBudget(cfg, makeSnap({ enrichRequests: 2 }), 'tts').allowed).toBe(true);

    const costFull = checkAiBudget(cfg, makeSnap({ estimatedCostUsd: 1.0 }), 'explain');
    expect(costFull.allowed).toBe(false);
    expect(costFull.reason).toContain('$1.00');
  });

  it('extracts Gemini token usage and accumulates estimated cost accurately', () => {
    const tokens = extractTokenUsage({
      usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 500 },
    });
    expect(tokens).toEqual({ inputTokens: 1000, outputTokens: 500 });

    const cost = estimateCallCostUsd(cfg, 'tts', 1000, 500);
    expect(cost).toBeCloseTo(0.003, 5);

    const updated = applyUsageToBucket(emptyBucket(), 'tts', 1000, 500, cost);
    expect(updated.totalRequests).toBe(1);
    expect(updated.ttsRequests).toBe(1);
    expect(updated.inputTokens).toBe(1000);
    expect(updated.estimatedCostUsd).toBe(cost);
  });
});

describe('multi-user auth, PIN hashing & session tokens', () => {
  it('validates usernames, reserved names, and 5-digit PINs strictly', () => {
    expect(validateUsername('maya_11').ok).toBe(true);
    expect(validateUsername('ab').ok).toBe(false);
    expect(validateUsername('bad name!').ok).toBe(false);
    expect(isReservedUsername('Admin', 'parent')).toBe(true);
    expect(isReservedUsername('parent', 'parent')).toBe(true);
    expect(isReservedUsername('maya', 'parent')).toBe(false);

    expect(validateFiveDigitPin('48291')).toEqual({ ok: true, value: '48291' });
    expect(validateFiveDigitPin('1234').ok).toBe(false);
    expect(validateFiveDigitPin('1234a').ok).toBe(false);
  });

  it('hashes and verifies 5-digit PINs with salted PBKDF2-SHA256', async () => {
    const { saltHex, hashHex } = await hashPin('48291');
    expect(saltHex.length).toBe(32);
    expect(hashHex.length).toBe(64);
    expect(await verifyPin('48291', saltHex, hashHex)).toBe(true);
    expect(await verifyPin('48292', saltHex, hashHex)).toBe(false);
  });

  it('signs and verifies HMAC session tokens and rejects tampered or expired tokens', async () => {
    const secret = 'test-session-secret-0123456789abcdef';
    const nowSec = Math.floor(Date.now() / 1000);
    const token = await signSessionToken(
      {
        sub: 'u_1234',
        username: 'maya',
        role: 'admin_preview',
        readOnly: true,
        adminUsername: 'admin',
        exp: nowSec + 3600,
      },
      secret
    );
    const verified = await verifySessionToken(token, secret, nowSec);
    expect(verified?.sub).toBe('u_1234');
    expect(verified?.role).toBe('admin_preview');
    expect(verified?.readOnly).toBe(true);

    // Tampered token must fail
    const tampered = token.slice(0, -1) + (token.endsWith('a') ? 'b' : 'a');
    expect(await verifySessionToken(tampered, secret, nowSec)).toBeNull();

    // Expired token must fail
    expect(await verifySessionToken(token, secret, nowSec + 4000)).toBeNull();
  });
});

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
});
