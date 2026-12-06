export const PARTS_OF_SPEECH = [
  'noun',
  'verb',
  'adjective',
  'adverb',
  'preposition',
  'conjunction',
  'phrase',
  'other',
] as const;

export type PartOfSpeech = (typeof PARTS_OF_SPEECH)[number];

export const EXPLAIN_VERDICTS = ['spot_on', 'almost', 'not_quite'] as const;
export type ExplainVerdict = (typeof EXPLAIN_VERDICTS)[number];

export const GEMINI_VOICES = [
  'Kore',
  'Aoede',
  'Leda',
  'Puck',
  'Charon',
  'Fenrir',
  'Zephyr',
] as const;
export type GeminiVoice = (typeof GEMINI_VOICES)[number];

export const ALLOWED_AUDIO_MIMES = [
  'audio/mp4',
  'audio/webm',
  'audio/ogg',
  'audio/wav',
  'audio/mpeg',
  'audio/x-m4a',
] as const;

export const LIMITS = {
  maxJsonBodyBytes: 64 * 1024,
  maxExplainBodyBytes: 3.5 * 1024 * 1024,
  maxAudioDecodedBytes: 2.5 * 1024 * 1024,
  maxWordLength: 64,
  maxDefinitionLength: 280,
  maxDefinitions: 4,
  maxSentenceLength: 240,
  maxSentences: 4,
  maxDistractorLength: 240,
  maxDistractors: 6,
  maxSynonymLength: 48,
  maxSynonyms: 6,
  maxTipLength: 220,
  maxTagLength: 32,
  maxTags: 8,
  maxTtsTextLength: 320,
  maxWordsTotal: 2000,
} as const;

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

export interface ValidatedWordInput {
  id?: string;
  word: string;
  partOfSpeech: PartOfSpeech;
  syllables: string;
  definition: string;
  definitions: string[];
  exampleSentences: string[];
  distractors: string[];
  synonyms: string[];
  antonyms: string[];
  spellingTip: string;
  tags: string[];
}

export interface ValidatedEnrichment {
  word: string;
  partOfSpeech: PartOfSpeech;
  syllables: string;
  definition: string;
  definitions: string[];
  exampleSentences: string[];
  distractors: string[];
  synonyms: string[];
  antonyms: string[];
  spellingTip: string;
}

export interface ValidatedExplainResult {
  transcript: string;
  verdict: ExplainVerdict;
  feedback: string;
  followUpTip: string;
  usedInSentence: boolean;
}

export interface TrackProgressInput {
  box: number;
  streak: number;
  attempts: number;
  correct: number;
  nextReviewAt: string;
  lastPracticedAt?: string;
}

export interface ExplainProgressInput {
  attempts: number;
  lastVerdict?: ExplainVerdict;
  lastPracticedAt?: string;
}

export interface WordProgressInput {
  spelling: TrackProgressInput;
  meaning: TrackProgressInput;
  explain: ExplainProgressInput;
}

/**
 * Removes control characters, angle brackets (defense-in-depth against tag injection),
 * collapses whitespace, and caps length.
 */
export function sanitizePlainText(raw: unknown, maxLength: number): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

/**
 * Validates a vocabulary word or short 11+ phrase (British English).
 * Permits Unicode letters, spaces, hyphens, and apostrophes only.
 */
export function validateWordText(raw: unknown): ValidationResult<string> {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Word must be a text string.' };
  }
  const normalized = raw
    .normalize('NFC')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2010-\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();

  if (normalized.length === 0) {
    return { ok: false, error: 'Please enter a word.' };
  }
  if (normalized.length > LIMITS.maxWordLength) {
    return { ok: false, error: `Word must be ${LIMITS.maxWordLength} characters or fewer.` };
  }
  if (!/^[\p{L}][\p{L}\s'-]*[\p{L}]$|^[\p{L}]$/u.test(normalized)) {
    return {
      ok: false,
      error: 'Words can only contain letters, spaces, hyphens, and apostrophes.',
    };
  }
  return { ok: true, value: normalized };
}

export function validateId(raw: unknown): ValidationResult<string> {
  if (typeof raw !== 'string' || !/^[a-zA-Z0-9_-]{4,64}$/.test(raw)) {
    return { ok: false, error: 'Invalid word identifier.' };
  }
  return { ok: true, value: raw };
}

export function normalizePartOfSpeech(raw: unknown): PartOfSpeech {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if ((PARTS_OF_SPEECH as readonly string[]).includes(lower)) {
      return lower as PartOfSpeech;
    }
  }
  return 'other';
}

function sanitizeStringList(
  raw: unknown,
  maxItems: number,
  maxItemLength: number
): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const cleaned = sanitizePlainText(item, maxItemLength);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function validateWordPayload(raw: unknown): ValidationResult<ValidatedWordInput> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Invalid word payload.' };
  }
  const obj = raw as Record<string, unknown>;
  const wordRes = validateWordText(obj.word);
  if (!wordRes.ok) return wordRes;

  let id: string | undefined;
  if (obj.id !== undefined) {
    const idRes = validateId(obj.id);
    if (!idRes.ok) return idRes;
    id = idRes.value;
  }

  const syllables = sanitizePlainText(obj.syllables ?? '', LIMITS.maxWordLength + 16)
    .replace(/[^a-zA-Z\p{L}\s'·-]/gu, '');
  const rawDefs = sanitizeStringList(
    obj.definitions,
    LIMITS.maxDefinitions,
    LIMITS.maxDefinitionLength
  );
  const singleDef = sanitizePlainText(obj.definition ?? '', LIMITS.maxDefinitionLength);
  const definitions =
    rawDefs.length > 0
      ? singleDef && !rawDefs.some((d) => d.toLowerCase() === singleDef.toLowerCase())
        ? [singleDef, ...rawDefs].slice(0, LIMITS.maxDefinitions)
        : rawDefs
      : singleDef
        ? [singleDef]
        : [];
  const definition = definitions[0] ?? '';
  const defLowerSet = new Set(definitions.map((d) => d.toLowerCase()));

  const exampleSentences = sanitizeStringList(
    obj.exampleSentences,
    LIMITS.maxSentences,
    LIMITS.maxSentenceLength
  );
  const distractors = sanitizeStringList(
    obj.distractors,
    LIMITS.maxDistractors,
    LIMITS.maxDistractorLength
  ).filter((d) => !defLowerSet.has(d.toLowerCase()));
  const synonyms = sanitizeStringList(
    obj.synonyms,
    LIMITS.maxSynonyms,
    LIMITS.maxSynonymLength
  );
  const antonyms = sanitizeStringList(
    obj.antonyms,
    LIMITS.maxSynonyms,
    LIMITS.maxSynonymLength
  );
  const spellingTip = sanitizePlainText(obj.spellingTip ?? '', LIMITS.maxTipLength);
  const tags = sanitizeStringList(obj.tags, LIMITS.maxTags, LIMITS.maxTagLength);

  return {
    ok: true,
    value: {
      id,
      word: wordRes.value,
      partOfSpeech: normalizePartOfSpeech(obj.partOfSpeech),
      syllables,
      definition,
      definitions,
      exampleSentences,
      distractors,
      synonyms,
      antonyms,
      spellingTip,
      tags,
    },
  };
}

function clampInt(raw: unknown, min: number, max: number, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(raw)));
}

function validateIsoDate(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string' || raw.length > 40) return fallback;
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) return fallback;
  return new Date(parsed).toISOString();
}

export function defaultWordProgress(nowIso = new Date().toISOString()): WordProgressInput {
  return {
    spelling: { box: 0, streak: 0, attempts: 0, correct: 0, nextReviewAt: nowIso },
    meaning: { box: 0, streak: 0, attempts: 0, correct: 0, nextReviewAt: nowIso },
    explain: { attempts: 0 },
  };
}

export function validateProgress(raw: unknown): ValidationResult<WordProgressInput> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Invalid progress payload.' };
  }
  const nowIso = new Date().toISOString();
  const obj = raw as Record<string, unknown>;
  const parseTrack = (t: unknown): TrackProgressInput => {
    const rec = t && typeof t === 'object' ? (t as Record<string, unknown>) : {};
    const attempts = clampInt(rec.attempts, 0, 100000, 0);
    const correct = clampInt(rec.correct, 0, attempts, 0);
    return {
      box: clampInt(rec.box, 0, 4, 0),
      streak: clampInt(rec.streak, 0, 10000, 0),
      attempts,
      correct,
      nextReviewAt: validateIsoDate(rec.nextReviewAt, nowIso),
      lastPracticedAt: rec.lastPracticedAt ? validateIsoDate(rec.lastPracticedAt, nowIso) : undefined,
    };
  };

  const expRec =
    obj.explain && typeof obj.explain === 'object'
      ? (obj.explain as Record<string, unknown>)
      : {};
  const lastVerdict =
    typeof expRec.lastVerdict === 'string' &&
    (EXPLAIN_VERDICTS as readonly string[]).includes(expRec.lastVerdict)
      ? (expRec.lastVerdict as ExplainVerdict)
      : undefined;

  return {
    ok: true,
    value: {
      spelling: parseTrack(obj.spelling),
      meaning: parseTrack(obj.meaning),
      explain: {
        attempts: clampInt(expRec.attempts, 0, 100000, 0),
        lastVerdict,
        lastPracticedAt: expRec.lastPracticedAt
          ? validateIsoDate(expRec.lastPracticedAt, nowIso)
          : undefined,
      },
    },
  };
}

export function normalizeAudioMime(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const base = raw.split(';')[0]?.trim().toLowerCase() ?? '';
  if ((ALLOWED_AUDIO_MIMES as readonly string[]).includes(base)) {
    return base;
  }
  return null;
}

export function validateTtsRequest(raw: unknown): ValidationResult<{
  text: string;
  kind: 'word' | 'sentence';
  voice: GeminiVoice;
}> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Invalid TTS request.' };
  }
  const obj = raw as Record<string, unknown>;
  const text = sanitizePlainText(obj.text, LIMITS.maxTtsTextLength);
  if (!text) {
    return { ok: false, error: 'Text to read aloud is required.' };
  }
  const kind = obj.kind === 'sentence' ? 'sentence' : 'word';
  const voice =
    typeof obj.voice === 'string' && (GEMINI_VOICES as readonly string[]).includes(obj.voice)
      ? (obj.voice as GeminiVoice)
      : 'Kore';
  return { ok: true, value: { text, kind, voice } };
}

export function validateExplainRequest(raw: unknown): ValidationResult<{
  word: string;
  definition: string;
  audioBase64: string;
  mimeType: string;
}> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Invalid explain request.' };
  }
  const obj = raw as Record<string, unknown>;
  const wordRes = validateWordText(obj.word);
  if (!wordRes.ok) return wordRes;

  const definition = sanitizePlainText(obj.definition ?? '', LIMITS.maxDefinitionLength);
  const mimeType = normalizeAudioMime(obj.mimeType);
  if (!mimeType) {
    return { ok: false, error: 'Unsupported audio format.' };
  }
  if (typeof obj.audioBase64 !== 'string' || obj.audioBase64.length < 32) {
    return { ok: false, error: 'Audio recording is empty.' };
  }
  const cleanB64 = obj.audioBase64.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+=*$/.test(cleanB64)) {
    return { ok: false, error: 'Malformed audio data.' };
  }
  const estimatedBytes = Math.floor((cleanB64.length * 3) / 4);
  if (estimatedBytes > LIMITS.maxAudioDecodedBytes) {
    return { ok: false, error: 'Recording is too long (maximum ~30 seconds).' };
  }
  return {
    ok: true,
    value: {
      word: wordRes.value,
      definition,
      audioBase64: cleanB64,
      mimeType,
    },
  };
}

export type EnrichmentValidationResult =
  | { ok: true; value: ValidatedEnrichment }
  | { ok: false; error: string; invalidWord?: boolean; suggestedCorrection?: string };

const NONSENSE_DEF_PATTERN =
  /\b(nonsense (term|word)|random keystrokes|keyboard mash|gibberish|not a real (english )?word|made-up word|meaningless string)\b/i;

export function validateEnrichmentResponse(
  raw: unknown,
  fallbackWord: string
): EnrichmentValidationResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'AI returned an unexpected format.' };
  }
  const obj = raw as Record<string, unknown>;
  const suggested =
    typeof obj.suggestedCorrection === 'string'
      ? sanitizePlainText(obj.suggestedCorrection, LIMITS.maxWordLength)
      : '';

  if (obj.isValidWord === false) {
    const customReason = sanitizePlainText(obj.invalidReason ?? '', 180);
    const suggestionHint =
      suggested && suggested.toLowerCase() !== fallbackWord.toLowerCase()
        ? ` Did you mean “${suggested}”?`
        : '';
    return {
      ok: false,
      invalidWord: true,
      suggestedCorrection: suggested || undefined,
      error: customReason
        ? `${customReason}${suggestionHint}`
        : `“${fallbackWord}” is not a recognised English word.${suggestionHint}`,
    };
  }

  const candidateWord = validateWordText(obj.word);
  const word = candidateWord.ok ? candidateWord.value : fallbackWord;
  const rawDefs = sanitizeStringList(
    obj.definitions,
    LIMITS.maxDefinitions,
    LIMITS.maxDefinitionLength
  );
  const singleDef = sanitizePlainText(obj.definition ?? '', LIMITS.maxDefinitionLength);
  const definitions = (
    rawDefs.length > 0
      ? singleDef && !rawDefs.some((d) => d.toLowerCase() === singleDef.toLowerCase())
        ? [singleDef, ...rawDefs].slice(0, LIMITS.maxDefinitions)
        : rawDefs
      : singleDef
        ? [singleDef]
        : []
  ).filter((d) => !NONSENSE_DEF_PATTERN.test(d));
  const definition = definitions[0] ?? '';

  if (!definition) {
    return {
      ok: false,
      invalidWord: true,
      suggestedCorrection: suggested || undefined,
      error: `“${fallbackWord}” does not appear to be a real English word and was not added.`,
    };
  }
  const defLowerSet = new Set(definitions.map((d) => d.toLowerCase()));
  const exampleSentences = sanitizeStringList(
    obj.exampleSentences,
    LIMITS.maxSentences,
    LIMITS.maxSentenceLength
  );
  const distractors = sanitizeStringList(
    obj.distractors,
    LIMITS.maxDistractors,
    LIMITS.maxDistractorLength
  ).filter((d) => !defLowerSet.has(d.toLowerCase()));

  return {
    ok: true,
    value: {
      word,
      partOfSpeech: normalizePartOfSpeech(obj.partOfSpeech),
      syllables: sanitizePlainText(obj.syllables ?? '', LIMITS.maxWordLength + 16),
      definition,
      definitions,
      exampleSentences,
      distractors,
      synonyms: sanitizeStringList(obj.synonyms, LIMITS.maxSynonyms, LIMITS.maxSynonymLength),
      antonyms: sanitizeStringList(obj.antonyms, LIMITS.maxSynonyms, LIMITS.maxSynonymLength),
      spellingTip: sanitizePlainText(obj.spellingTip ?? '', LIMITS.maxTipLength),
    },
  };
}

export function validateExplainResponse(raw: unknown): ValidationResult<ValidatedExplainResult> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'AI returned an unexpected feedback format.' };
  }
  const obj = raw as Record<string, unknown>;
  const verdict: ExplainVerdict =
    typeof obj.verdict === 'string' &&
    (EXPLAIN_VERDICTS as readonly string[]).includes(obj.verdict)
      ? (obj.verdict as ExplainVerdict)
      : 'almost';

  const feedback = sanitizePlainText(obj.feedback, 400);
  if (!feedback) {
    return { ok: false, error: 'AI feedback was empty.' };
  }

  return {
    ok: true,
    value: {
      transcript: sanitizePlainText(obj.transcript ?? '', 500),
      verdict,
      feedback,
      followUpTip: sanitizePlainText(obj.followUpTip ?? '', 260),
      usedInSentence: Boolean(obj.usedInSentence),
    },
  };
}
