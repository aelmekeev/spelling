import { describe, expect, it } from 'vitest';
import {
  AUTH_THROTTLE,
  getInviteThrottleBuckets,
  getLoginThrottleBuckets,
  hashPin,
  isAuthAttemptThrottled,
  isReservedUsername,
  isTokenVersionValid,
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
  normalizeUsageSnapshot,
  recordUsageInSnapshot,
} from '../shared/aiLimits.ts';
import { buildProductionCsp } from '../shared/csp.ts';
import { buildUserStatsFromAggregates } from '../shared/stats.ts';
import {
  defaultWordProgress,
  validateEnrichmentResponse,
  validateExplainRequest,
  validateTtsRequest,
  validateWordPayload,
  validateWordText,
} from '../shared/validation.ts';
import { pcm16ToWav } from '../shared/wav.ts';
import { makeTtsCacheKey } from '../src/lib/audio.ts';
import { parseBulkWordsInput, runWithRetries } from '../src/lib/bulkImport.ts';
import { diffSpelling, isSpellingExactMatch, maskWordInSentence } from '../src/lib/diff.ts';
import { buildMeaningChoices } from '../src/lib/meaningOptions.ts';
import {
  buildPracticeSession,
  computeLibraryStats,
  updateWordProgressForMode,
} from '../src/lib/spacedRepetition.ts';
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
        isValidWord: true,
        suggestedCorrection: '',
        invalidReason: '',
        word: 'accommodate',
        partOfSpeech: 'verb',
        definition: 'To provide room for someone.',
        exampleSentences: ['The hall can accommodate everyone.'],
        distractors: ['To refuse entry to visitors.'],
      },
      'accommodate'
    );
    expect(enriched.ok).toBe(true);

    const gibberish = validateEnrichmentResponse(
      {
        isValidWord: false,
        suggestedCorrection: '',
        invalidReason: 'Not a real English word.',
        word: 'Alskdjals',
        partOfSpeech: 'other',
        definition: '',
      },
      'Alskdjals'
    );
    expect(gibberish.ok).toBe(false);
    if (!gibberish.ok) expect(gibberish.invalidWord).toBe(true);

    const typo = validateEnrichmentResponse(
      {
        isValidWord: false,
        suggestedCorrection: 'benevolent',
        invalidReason: 'This looks like a spelling mistake.',
        word: 'benevolant',
        partOfSpeech: 'adjective',
        definition: '',
      },
      'benevolant'
    );
    expect(typo.ok).toBe(false);
    if (!typo.ok) {
      expect(typo.invalidWord).toBe(true);
      expect(typo.error).toContain('benevolent');
    }

    // Defense-in-depth: reject invented nonsense definitions even if model sets isValidWord=true
    const sneakyNonsense = validateEnrichmentResponse(
      {
        isValidWord: true,
        word: 'Alskdjals',
        partOfSpeech: 'noun',
        definition: 'A nonsense term used as a placeholder or example of random keystrokes.',
      },
      'Alskdjals'
    );
    expect(sneakyNonsense.ok).toBe(false);
    if (!sneakyNonsense.ok) expect(sneakyNonsense.invalidWord).toBe(true);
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

  it('excludes flagged words from practice sessions and due counts', () => {
    const words = createStarterWords();
    words[0].flagged = true;
    words[1].flagged = true;

    const spellingCards = buildPracticeSession({ words, mode: 'spelling', count: 10 });
    expect(spellingCards.length).toBe(words.length - 2);
    expect(spellingCards.every((c) => !c.word.flagged)).toBe(true);

    const meaningCards = buildPracticeSession({ words, mode: 'meaning', count: 10 });
    expect(meaningCards.every((c) => !c.word.flagged)).toBe(true);

    const stats = computeLibraryStats(words);
    expect(stats.dueSpelling).toBe(words.length - 2);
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

  it('uses voice- and model-agnostic v3 TTS cache keys and versions regenerated audio cleanly', () => {
    const v1 = makeTtsCacheKey('  Terrify ', 'word');
    expect(v1).toBe('v3:word:terrify');
    expect(makeTtsCacheKey('terrify', 'word', 1)).toBe(v1);

    const v2 = makeTtsCacheKey('terrify', 'word', 2);
    expect(v2).toBe('v3:word:terrify:r2');
    expect(v2).not.toBe(v1);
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

  it('rolls over daily/monthly usage snapshots and enforces browser-mode budget', () => {
    const day1 = new Date('2026-12-07T10:00:00.000Z');
    let snap = normalizeUsageSnapshot(null, cfg, day1);
    snap = recordUsageInSnapshot(
      snap,
      cfg,
      'enrich',
      { usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 100 } },
      day1
    );
    snap = recordUsageInSnapshot(
      snap,
      cfg,
      'enrich',
      { usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 100 } },
      new Date('2026-12-07T10:01:00.000Z')
    );

    // Daily enrich cap (2) is now reached
    expect(checkAiBudget(cfg, snap, 'enrich', new Date('2026-12-07T10:02:00.000Z').getTime()).allowed).toBe(
      false
    );

    // Next UTC day resets daily bucket & prunes old burst timestamps while preserving monthly totals
    const day2 = new Date('2026-12-08T08:00:00.000Z');
    const rolled = normalizeUsageSnapshot(snap, cfg, day2);
    expect(rolled.day.totalRequests).toBe(0);
    expect(rolled.month.totalRequests).toBe(2);
    expect(rolled.recentTimestamps).toEqual([]);
    expect(checkAiBudget(cfg, rolled, 'enrich', day2.getTime()).allowed).toBe(true);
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

  it('preserves token_version (tv) and revokes older user tokens after PIN reset', async () => {
    const secret = 'test-session-secret-0123456789abcdef';
    const nowSec = Math.floor(Date.now() / 1000);

    const v1Token = await signSessionToken(
      { sub: 'u_1234', username: 'maya', role: 'user', readOnly: false, tv: 1, exp: nowSec + 3600 },
      secret
    );
    const v1Payload = await verifySessionToken(v1Token, secret, nowSec);
    expect(v1Payload?.tv).toBe(1);

    // Malformed tv values must be rejected
    const badTvToken = await signSessionToken(
      { sub: 'u_1234', username: 'maya', role: 'user', readOnly: false, tv: 0, exp: nowSec + 3600 },
      secret
    );
    expect(await verifySessionToken(badTvToken, secret, nowSec)).toBeNull();

    // Legacy token without tv (treated as version 1)
    const legacyToken = await signSessionToken(
      { sub: 'u_1234', username: 'maya', role: 'user', readOnly: false, exp: nowSec + 3600 },
      secret
    );
    const legacyPayload = await verifySessionToken(legacyToken, secret, nowSec);
    expect(legacyPayload?.tv).toBeUndefined();

    // Both v1 and legacy tokens pass when DB token_version is 1
    expect(isTokenVersionValid(v1Payload?.tv, 1)).toBe(true);
    expect(isTokenVersionValid(legacyPayload?.tv, 1)).toBe(true);

    // After Admin PIN reset increments token_version -> 2, both are revoked
    expect(isTokenVersionValid(v1Payload?.tv, 2)).toBe(false);
    expect(isTokenVersionValid(legacyPayload?.tv, 2)).toBe(false);

    // Newly minted tv=2 token succeeds
    const v2Token = await signSessionToken(
      { sub: 'u_1234', username: 'maya', role: 'user', readOnly: false, tv: 2, exp: nowSec + 3600 },
      secret
    );
    const v2Payload = await verifySessionToken(v2Token, secret, nowSec);
    expect(isTokenVersionValid(v2Payload?.tv, 2)).toBe(true);
  });

  it('builds per-user global, per-user-IP, and invite throttle buckets and enforces 15-min windows', () => {
    const loginBuckets = getLoginThrottleBuckets('  Maya  ', '203.0.113.10');
    expect(loginBuckets).toEqual({
      userIpBucket: 'login:maya:203.0.113.10',
      globalUserBucket: 'login_user:maya',
      ipBucket: 'login_ip:203.0.113.10',
    });

    // Different IP still shares globalUserBucket for the same username
    const otherIpBuckets = getLoginThrottleBuckets('MAYA', '198.51.100.7');
    expect(otherIpBuckets.globalUserBucket).toBe(loginBuckets.globalUserBucket);
    expect(otherIpBuckets.userIpBucket).not.toBe(loginBuckets.userIpBucket);

    const inviteBuckets = getInviteThrottleBuckets('203.0.113.10');
    expect(inviteBuckets).toEqual({
      ipBucket: 'register_invite:203.0.113.10',
      globalBucket: 'register_invite_global',
    });

    const now = 1_700_000_000_000;
    expect(isAuthAttemptThrottled(null, AUTH_THROTTLE.loginPerUserIpMax, now)).toBe(false);
    expect(
      isAuthAttemptThrottled({ failures: 4, window_start: now - 1000 }, AUTH_THROTTLE.loginPerUserIpMax, now)
    ).toBe(false);
    expect(
      isAuthAttemptThrottled({ failures: 5, window_start: now - 1000 }, AUTH_THROTTLE.loginPerUserIpMax, now)
    ).toBe(true);
    // Expired 15-minute window clears the lockout
    expect(
      isAuthAttemptThrottled(
        { failures: 50, window_start: now - AUTH_THROTTLE.windowMs },
        AUTH_THROTTLE.loginPerUserGlobalMax,
        now
      )
    ).toBe(false);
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

  it('picks randomly across multiple definitions and never places alternate valid definitions as distractors', () => {
    const words = createStarterWords();
    const target = words.find((w) => w.word === 'benevolent')!;
    expect(target.definitions.length).toBe(3);

    // Inject one of target's own alternate definitions into distractors to confirm it gets excluded
    const targetWithOverlap = {
      ...target,
      distractors: [target.definitions[1], ...target.distractors],
    };

    const optFirst = buildMeaningChoices(targetWithOverlap, words, () => 0.0);
    const optLast = buildMeaningChoices(targetWithOverlap, words, () => 0.99);
    const correctFirst = optFirst.find((o) => o.isCorrect)!;
    const correctLast = optLast.find((o) => o.isCorrect)!;

    expect(correctFirst.text).toBe(target.definitions[0]);
    expect(correctLast.text).toBe(target.definitions[2]);
    // None of the distractors in either question may match ANY of target's 3 valid definitions
    const validLower = new Set(target.definitions.map((d) => d.toLowerCase()));
    for (const o of [...optFirst, ...optLast]) {
      if (!o.isCorrect) {
        expect(validLower.has(o.text.toLowerCase())).toBe(false);
      }
    }
  });
});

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

describe('production Content-Security-Policy builder', () => {
  it('pins connect-src to the configured Worker origin and disallows inline scripts', () => {
    const csp = buildProductionCsp('https://wordbook-11plus-worker.example.workers.dev/api');
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain("script-src 'self' 'unsafe-inline'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain(
      "connect-src 'self' https://generativelanguage.googleapis.com https://wordbook-11plus-worker.example.workers.dev"
    );
    expect(csp).not.toContain('https://*.workers.dev');
    expect(csp).not.toContain('frame-ancestors');
  });

  it('falls back to *.workers.dev and local wrangler when no default server URL is set', () => {
    const csp = buildProductionCsp('');
    expect(csp).toContain('https://*.workers.dev');
    expect(csp).toContain('http://localhost:8787');
  });
});

describe('aggregated user statistics', () => {
  it('computes unbounded totals from SQL mode/outcome aggregates while capping recentEvents at 25', () => {
    const words = createStarterWords();
    words[0].progress.spelling = {
      box: 3,
      streak: 3,
      attempts: 5,
      correct: 5,
      nextReviewAt: '2026-12-20T00:00:00.000Z',
    };
    words[1].progress.spelling = {
      box: 1,
      streak: 0,
      attempts: 4,
      correct: 1,
      nextReviewAt: '2026-12-12T00:00:00.000Z',
    };

    const recent30 = Array.from({ length: 30 }, (_, idx) => ({
      id: `ev_${idx}`,
      word: words[0].word,
      mode: 'spelling',
      outcome: 'correct',
      createdAt: '2026-12-12T10:00:00.000Z',
    }));

    const stats = buildUserStatsFromAggregates(
      words,
      {
        attempts7d: 180,
        attempts30d: 720,
        modeOutcomes: [
          { mode: 'spelling', outcome: 'correct', count: 800 },
          { mode: 'spelling', outcome: 'hinted', count: 50 },
          { mode: 'spelling', outcome: 'incorrect', count: 150 },
          { mode: 'meaning', outcome: 'correct', count: 600 },
          { mode: 'explain', outcome: 'spot_on', count: 40 },
          { mode: 'explain', outcome: 'almost', count: 15 },
        ],
      },
      recent30
    );

    expect(stats.attempts7d).toBe(180);
    expect(stats.attempts30d).toBe(720);
    expect(stats.byMode.spelling).toEqual({
      attempts: 1000,
      confident: 800,
      hinted: 50,
      missed: 150,
    });
    expect(stats.byMode.meaning).toEqual({
      attempts: 600,
      confident: 600,
      hinted: 0,
      missed: 0,
    });
    expect(stats.byMode.explain).toEqual({
      attempts: 55,
      spotOn: 40,
      almost: 15,
      notQuite: 0,
    });
    expect(stats.recentEvents.length).toBe(25);
    expect(stats.trickyWords[0]?.id).toBe(words[1].id);
  });
});
