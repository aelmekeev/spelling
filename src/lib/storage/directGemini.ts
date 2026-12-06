import {
  buildEnrichPayload,
  buildExplainPayload,
  buildTtsPayload,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_GEMINI_TTS_MODEL,
  extractGeminiAudio,
  extractGeminiText,
} from '../../../shared/geminiPrompts.ts';
import {
  validateEnrichmentResponse,
  validateExplainResponse,
  type GeminiVoice,
  type ValidatedEnrichment,
  type ValidatedExplainResult,
} from '../../../shared/validation.ts';
import { base64ToBytes, parsePcmRateFromMime, pcm16ToWav } from '../../../shared/wav.ts';

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

async function callGemini(
  apiKey: string,
  model: string,
  payload: unknown,
  timeoutMs = 28000
): Promise<unknown> {
  if (!apiKey.trim()) {
    throw new Error('Add your Gemini API key in Settings (or connect a server) to use AI features.');
  }
  const safeModel = model.trim().replace(/[^a-zA-Z0-9._-]/g, '') || DEFAULT_GEMINI_MODEL;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${GEMINI_BASE}/${encodeURIComponent(safeModel)}:generateContent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey.trim(),
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (!res.ok) {
      let detail = `Gemini API error (${res.status})`;
      try {
        const errJson = (await res.json()) as { error?: { message?: string } };
        if (errJson?.error?.message) {
          detail = errJson.error.message;
        }
      } catch {
        // Ignore parse failure
      }
      throw new Error(detail);
    }
    return await res.json();
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Request to Gemini timed out. Please try again.');
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function directGeminiEnrich(
  apiKey: string,
  model: string,
  word: string,
  note = ''
): Promise<ValidatedEnrichment> {
  const payload = buildEnrichPayload(word, note);
  const raw = await callGemini(apiKey, model || DEFAULT_GEMINI_MODEL, payload);
  const text = extractGeminiText(raw);
  if (!text) {
    throw new Error('Gemini returned an empty response.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Could not parse Gemini JSON response.');
  }
  const validated = validateEnrichmentResponse(parsed, word);
  if (!validated.ok) {
    const err = new Error(validated.error) as Error & { status?: number };
    if (validated.invalidWord) err.status = 422;
    throw err;
  }
  return validated.value;
}

export async function directGeminiExplain(
  apiKey: string,
  model: string,
  params: { word: string; definition: string; audioBase64: string; mimeType: string }
): Promise<ValidatedExplainResult> {
  const payload = buildExplainPayload(
    params.word,
    params.definition,
    params.audioBase64,
    params.mimeType
  );
  const raw = await callGemini(apiKey, model || DEFAULT_GEMINI_MODEL, payload, 35000);
  const text = extractGeminiText(raw);
  if (!text) {
    throw new Error('Gemini returned an empty evaluation.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Could not parse Gemini evaluation response.');
  }
  const validated = validateExplainResponse(parsed);
  if (!validated.ok) {
    throw new Error(validated.error);
  }
  return validated.value;
}

export async function directGeminiTts(
  apiKey: string,
  ttsModel: string,
  params: { text: string; kind: 'word' | 'sentence'; voice: GeminiVoice }
): Promise<Blob> {
  const payload = buildTtsPayload(params.text, params.kind, params.voice);
  const raw = await callGemini(apiKey, ttsModel || DEFAULT_GEMINI_TTS_MODEL, payload, 12000);
  const audio = extractGeminiAudio(raw);
  if (!audio) {
    throw new Error('Gemini TTS did not return audio.');
  }
  const rawBytes = base64ToBytes(audio.dataBase64);
  if (audio.mimeType.toLowerCase().includes('pcm') || audio.mimeType.toLowerCase().includes('l16')) {
    const rate = parsePcmRateFromMime(audio.mimeType);
    const wavBytes = pcm16ToWav(rawBytes, rate, 1);
    return new Blob([wavBytes.buffer as ArrayBuffer], { type: 'audio/wav' });
  }
  return new Blob([rawBytes.buffer as ArrayBuffer], { type: audio.mimeType || 'audio/wav' });
}
