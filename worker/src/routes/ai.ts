import { utcDayKey, utcMonthKey } from '../../../shared/aiLimits.ts';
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
  LIMITS,
  sanitizePlainText,
  validateEnrichmentResponse,
  validateExplainRequest,
  validateExplainResponse,
  validateTtsRequest,
  validateWordText,
} from '../../../shared/validation.ts';
import { base64ToBytes, parsePcmRateFromMime, pcm16ToWav } from '../../../shared/wav.ts';
import { jsonResponse, readBoundedJson, securityHeaders, sha256Hex } from '../http.ts';
import {
  checkAiRateLimit,
  checkWorkerAiBudget,
  getD1UsageBucket,
  recordWorkerAiUsage,
} from '../limits.ts';
import type { AuthedRequestContext } from '../types.ts';

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export class UpstreamGeminiError extends Error {
  upstreamStatus: number;
  upstreamDetail: string;
  constructor(status: number, detail: string) {
    super(`Upstream AI service returned status ${status}${detail ? `: ${detail}` : ''}`);
    this.upstreamStatus = status;
    this.upstreamDetail = detail;
  }
}

async function callGemini(apiKey: string, model: string, payload: unknown): Promise<unknown> {
  const safeModel = model.replace(/[^a-zA-Z0-9._-]/g, '') || DEFAULT_GEMINI_MODEL;
  const res = await fetch(`${GEMINI_BASE}/${encodeURIComponent(safeModel)}:generateContent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    let detail = '';
    try {
      const errJson = (await res.json()) as { error?: { message?: string } };
      detail = errJson?.error?.message ? String(errJson.error.message).slice(0, 300) : '';
    } catch {
      // ignore non-JSON body
    }
    throw new UpstreamGeminiError(res.status, detail);
  }
  return await res.json();
}

export async function handleAiRoutes(ctx: AuthedRequestContext): Promise<Response | null> {
  const { request, env, pathname, origin, allowedOrigins, limits } = ctx;

  if (!pathname.startsWith('/api/ai/')) return null;

  if (pathname === '/api/ai/usage' && request.method === 'GET') {
    const now = new Date();
    const dayKey = utcDayKey(now);
    const monthKey = utcMonthKey(now);
    const [day, month] = await Promise.all([
      getD1UsageBucket(env.DB, `day:${dayKey}`),
      getD1UsageBucket(env.DB, `month:${monthKey}`),
    ]);
    return jsonResponse(
      {
        dayKey,
        monthKey,
        day,
        month,
        limits: {
          enabled: limits.enabled,
          burstWindowMinutes: limits.burstWindowMinutes,
          maxRequestsPerBurstWindow: limits.maxRequestsPerBurstWindow,
          perDay: limits.perDay,
          perMonth: limits.perMonth,
        },
      },
      200,
      origin,
      allowedOrigins
    );
  }

  if (request.method !== 'POST') return null;

  // Handle TTS first so R2 cache hits succeed without consuming Gemini quota or requiring GEMINI_API_KEY
  if (pathname === '/api/ai/tts') {
    const parsed = await readBoundedJson(request, LIMITS.maxJsonBodyBytes);
    if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, origin, allowedOrigins);
    const ttsCheck = validateTtsRequest(parsed.data);
    if (!ttsCheck.ok) return jsonResponse({ error: ttsCheck.error }, 400, origin, allowedOrigins);

    const ttsModel = (env.GEMINI_TTS_MODEL || DEFAULT_GEMINI_TTS_MODEL).replace(
      /[^a-zA-Z0-9._-]/g,
      ''
    );
    const cacheHash = await sha256Hex(
      `v2:${ttsModel}:${ttsCheck.value.kind}:${ttsCheck.value.voice}:${ttsCheck.value.text.toLowerCase()}`
    );
    const cacheKey = `tts/${cacheHash}.wav`;

    if (env.AUDIO_CACHE) {
      const cached = await env.AUDIO_CACHE.get(cacheKey);
      if (cached) {
        const headers = securityHeaders(origin, allowedOrigins);
        headers.set('Content-Type', cached.httpMetadata?.contentType || 'audio/wav');
        headers.set('Cache-Control', 'private, max-age=86400');
        headers.set('X-Audio-Cache', 'HIT');
        return new Response(cached.body, { status: 200, headers });
      }
    }

    const apiKey = (env.GEMINI_API_KEY ?? '').trim();
    if (!apiKey) {
      return jsonResponse(
        { error: 'GEMINI_API_KEY is not configured on this Worker.' },
        503,
        origin,
        allowedOrigins
      );
    }

    const clientIp = request.headers.get('CF-Connecting-IP') ?? 'unknown';
    const withinLimit = await checkAiRateLimit(env, clientIp, limits);
    if (!withinLimit) {
      return jsonResponse(
        {
          error: `Short-term Gemini safety limit reached (${limits.maxRequestsPerBurstWindow} calls per ${limits.burstWindowMinutes} min). Please wait a few minutes.`,
        },
        429,
        origin,
        allowedOrigins
      );
    }

    const budget = await checkWorkerAiBudget(env, limits, 'tts');
    if (!budget.allowed) return jsonResponse({ error: budget.reason }, 429, origin, allowedOrigins);

    const payload = buildTtsPayload(
      ttsCheck.value.text,
      ttsCheck.value.kind,
      ttsCheck.value.voice
    );
    const raw = await callGemini(apiKey, ttsModel, payload);
    await recordWorkerAiUsage(env, limits, 'tts', raw);
    const audio = extractGeminiAudio(raw);
    if (!audio) return jsonResponse({ error: 'AI did not return audio.' }, 502, origin, allowedOrigins);

    const rawBytes = base64ToBytes(audio.dataBase64);
    const isPcm =
      audio.mimeType.toLowerCase().includes('pcm') ||
      audio.mimeType.toLowerCase().includes('l16');
    const outBytes = isPcm
      ? pcm16ToWav(rawBytes, parsePcmRateFromMime(audio.mimeType), 1)
      : rawBytes;
    const outMime = isPcm ? 'audio/wav' : audio.mimeType;

    if (env.AUDIO_CACHE) {
      try {
        await env.AUDIO_CACHE.put(cacheKey, outBytes.buffer as ArrayBuffer, {
          httpMetadata: { contentType: outMime },
        });
      } catch {
        // Cache write is best-effort; still return generated audio
      }
    }

    const headers = securityHeaders(origin, allowedOrigins);
    headers.set('Content-Type', outMime);
    headers.set('Cache-Control', 'private, max-age=86400');
    headers.set('X-Audio-Cache', env.AUDIO_CACHE ? 'MISS' : 'BYPASS');
    return new Response(outBytes.buffer as ArrayBuffer, { status: 200, headers });
  }

  const apiKey = (env.GEMINI_API_KEY ?? '').trim();
  if (!apiKey) {
    return jsonResponse(
      { error: 'GEMINI_API_KEY is not configured on this Worker.' },
      503,
      origin,
      allowedOrigins
    );
  }

  const clientIp = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  const withinLimit = await checkAiRateLimit(env, clientIp, limits);
  if (!withinLimit) {
    return jsonResponse(
      {
        error: `Short-term Gemini safety limit reached (${limits.maxRequestsPerBurstWindow} calls per ${limits.burstWindowMinutes} min). Please wait a few minutes.`,
      },
      429,
      origin,
      allowedOrigins
    );
  }

  if (pathname === '/api/ai/enrich') {
    const parsed = await readBoundedJson(request, LIMITS.maxJsonBodyBytes);
    if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, origin, allowedOrigins);
    const body = parsed.data as { word?: unknown; note?: unknown };
    const wordCheck = validateWordText(body?.word);
    if (!wordCheck.ok) return jsonResponse({ error: wordCheck.error }, 400, origin, allowedOrigins);
    const note = sanitizePlainText(body?.note ?? '', 120);

    const budget = await checkWorkerAiBudget(env, limits, 'enrich');
    if (!budget.allowed) return jsonResponse({ error: budget.reason }, 429, origin, allowedOrigins);

    const payload = buildEnrichPayload(wordCheck.value, note);
    const raw = await callGemini(apiKey, env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL, payload);
    await recordWorkerAiUsage(env, limits, 'enrich', raw);
    const text = extractGeminiText(raw);
    if (!text) return jsonResponse({ error: 'AI returned an empty response.' }, 502, origin, allowedOrigins);

    const validated = validateEnrichmentResponse(JSON.parse(text), wordCheck.value);
    if (!validated.ok) {
      return jsonResponse(
        { error: validated.error },
        validated.invalidWord ? 422 : 502,
        origin,
        allowedOrigins
      );
    }
    return jsonResponse(validated.value, 200, origin, allowedOrigins);
  }

  if (pathname === '/api/ai/explain') {
    const parsed = await readBoundedJson(request, LIMITS.maxExplainBodyBytes);
    if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, origin, allowedOrigins);
    const reqCheck = validateExplainRequest(parsed.data);
    if (!reqCheck.ok) return jsonResponse({ error: reqCheck.error }, 400, origin, allowedOrigins);

    const budget = await checkWorkerAiBudget(env, limits, 'explain');
    if (!budget.allowed) return jsonResponse({ error: budget.reason }, 429, origin, allowedOrigins);

    const payload = buildExplainPayload(
      reqCheck.value.word,
      reqCheck.value.definition,
      reqCheck.value.audioBase64,
      reqCheck.value.mimeType
    );
    const raw = await callGemini(apiKey, env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL, payload);
    await recordWorkerAiUsage(env, limits, 'explain', raw);
    const text = extractGeminiText(raw);
    if (!text) return jsonResponse({ error: 'AI returned an empty evaluation.' }, 502, origin, allowedOrigins);

    const validated = validateExplainResponse(JSON.parse(text));
    if (!validated.ok) return jsonResponse({ error: validated.error }, 502, origin, allowedOrigins);
    return jsonResponse(validated.value, 200, origin, allowedOrigins);
  }

  return null;
}
