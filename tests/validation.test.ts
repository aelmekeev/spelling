import { describe, expect, it } from 'vitest';
import {
  validateEnrichmentResponse,
  validateExplainRequest,
  validateTtsRequest,
  validateWordPayload,
  validateWordText,
} from '../shared/validation.ts';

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
