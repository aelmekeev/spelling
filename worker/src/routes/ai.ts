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
  GEMINI_VOICES,
  LIMITS,
  sanitizePlainText,
  validateEnrichmentResponse,
  validateExplainRequest,
  validateExplainResponse,
  validateId,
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

async function ttsR2CacheKey(
  ttsModel: string,
  kind: 'word' | 'sentence',
  voice: string,
  text: string
): Promise<string> {
  const hash = await sha256Hex(`v2:${ttsModel}:${kind}:${voice}:${text.toLowerCase()}`);
  return `tts/${hash}.wav`;
}

export async function handleAiRoutes(ctx: AuthedRequestContext): Promise<Response | null> {
  const { request, env, pathname, origin, allowedOrigins, limits, session } = ctx;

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

  // Admin-only TTS regeneration: purges R2 audio cache across all voices, generates fresh audio,
  // and increments common_words.audio_version so all student devices auto-refresh local IndexedDB.
  if (pathname === '/api/ai/tts/regenerate') {
    if (session.role !== 'admin') {
      return jsonResponse({ error: 'Admin access required.' }, 403, origin, allowedOrigins);
    }
    const parsed = await readBoundedJson(request, LIMITS.maxJsonBodyBytes);
    if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, origin, allowedOrigins);
    const ttsCheck = validateTtsRequest(parsed.data);
    if (!ttsCheck.ok) return jsonResponse({ error: ttsCheck.error }, 400, origin, allowedOrigins);

    const rawCommonId = (parsed.data as { commonWordId?: unknown })?.commonWordId;
    const commonIdCheck =
      typeof rawCommonId === 'string' && rawCommonId ? validateId(rawCommonId) : null;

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

    const ttsModel = (env.GEMINI_TTS_MODEL || DEFAULT_GEMINI_TTS_MODEL).replace(
      /[^a-zA-Z0-9._-]/g,
      ''
    );

    // Purge cached clips across ALL voices in R2 for this text + kind
    if (env.AUDIO_CACHE) {
      const allKeys = await Promise.all(
        GEMINI_VOICES.map((v) => ttsR2CacheKey(ttsModel, ttsCheck.value.kind, v, ttsCheck.value.text))
      );
      try {
        await env.AUDIO_CACHE.delete(allKeys);
      } catch {
        // Best-effort purge; we will overwrite the active voice key below
      }
    }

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

    const activeCacheKey = await ttsR2CacheKey(
      ttsModel,
      ttsCheck.value.kind,
      ttsCheck.value.voice,
      ttsCheck.value.text
    );
    if (env.AUDIO_CACHE) {
      try {
        await env.AUDIO_CACHE.put(activeCacheKey, outBytes.buffer as ArrayBuffer, {
          httpMetadata: { contentType: outMime },
        });
      } catch {
        // Cache write is best-effort
      }
    }

    // Bump audio_version on matching common_words so student devices automatically bust IndexedDB
    let nextAudioVersion = 2;
    const now = new Date().toISOString();
    if (commonIdCheck?.ok) {
      await env.DB.prepare(
        'UPDATE common_words SET audio_version = audio_version + 1, updated_at = ? WHERE id = ?'
      )
        .bind(now, commonIdCheck.value)
        .run();
      const row = await env.DB.prepare('SELECT audio_version FROM common_words WHERE id = ?')
        .bind(commonIdCheck.value)
        .first<{ audio_version: number }>();
      if (row) nextAudioVersion = Math.max(2, Number(row.audio_version ?? 2));
    } else if (ttsCheck.value.kind === 'word') {
      const lower = ttsCheck.value.text.trim().toLowerCase();
      await env.DB.prepare(
        'UPDATE common_words SET audio_version = audio_version + 1, updated_at = ? WHERE word_lower = ?'
      )
        .bind(now, lower)
        .run();
      const row = await env.DB.prepare(
        'SELECT MAX(audio_version) AS audio_version FROM common_words WHERE word_lower = ?'
      )
        .bind(lower)
        .first<{ audio_version: number | null }>();
      if (row?.audio_version) nextAudioVersion = Math.max(2, Number(row.audio_version));
    }

    const headers = securityHeaders(origin, allowedOrigins);
    headers.set('Content-Type', outMime);
    headers.set('Cache-Control', 'no-store');
    headers.set('X-Audio-Cache', 'REGENERATED');
    headers.set('X-Audio-Version', String(nextAudioVersion));
    return new Response(outBytes.buffer as ArrayBuffer, { status: 200, headers });
  }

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
    const cacheKey = await ttsR2CacheKey(
      ttsModel,
      ttsCheck.value.kind,
      ttsCheck.value.voice,
      ttsCheck.value.text
    );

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
