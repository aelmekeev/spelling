import {
  buildEnrichPayload,
  buildExplainPayload,
  buildTtsPayload,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_GEMINI_TTS_MODEL,
  extractGeminiAudio,
  extractGeminiText,
} from '../../shared/geminiPrompts.ts';
import {
  defaultWordProgress,
  LIMITS,
  sanitizePlainText,
  validateEnrichmentResponse,
  validateExplainRequest,
  validateExplainResponse,
  validateId,
  validateProgress,
  validateTtsRequest,
  validateWordPayload,
  validateWordText,
} from '../../shared/validation.ts';
import { base64ToBytes, parsePcmRateFromMime, pcm16ToWav } from '../../shared/wav.ts';

interface Env {
  DB: D1Database;
  GEMINI_API_KEY?: string;
  APP_PASSCODE?: string;
  ALLOWED_ORIGINS?: string;
  GEMINI_MODEL?: string;
  GEMINI_TTS_MODEL?: string;
  AI_RATE_LIMIT_PER_10M?: string;
}

interface WordRow {
  id: string;
  word: string;
  part_of_speech: string;
  syllables: string;
  definition: string;
  example_sentences_json: string;
  distractors_json: string;
  synonyms_json: string;
  antonyms_json: string;
  spelling_tip: string;
  tags_json: string;
  progress_json: string;
  created_at: string;
  updated_at: string;
}

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

function parseAllowedOrigins(raw?: string): Set<string> {
  const out = new Set<string>();
  if (!raw) return out;
  for (const part of raw.split(',')) {
    const trimmed = part.trim().replace(/\/+$/, '');
    if (trimmed) out.add(trimmed);
  }
  return out;
}

function securityHeaders(origin: string | null, allowed: Set<string>): Headers {
  const headers = new Headers();
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Permissions-Policy', 'camera=(), geolocation=(), microphone=(self)');
  headers.set('Cache-Control', 'no-store');
  headers.set('Vary', 'Origin');

  if (origin && allowed.has(origin)) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    headers.set('Access-Control-Max-Age', '600');
  }
  return headers;
}

function jsonResponse(
  body: unknown,
  status: number,
  origin: string | null,
  allowed: Set<string>
): Response {
  const headers = securityHeaders(origin, allowed);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(body), { status, headers });
}

/**
 * Constant-time string comparison using HMAC-SHA256 digests so passcode checks
 * never leak length or character timing information.
 */
async function timingSafePasscodeMatch(provided: string, expected: string): Promise<boolean> {
  const enc = new TextEncoder();
  const key = (await crypto.subtle.generateKey(
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )) as CryptoKey;
  const [sigA, sigB] = await Promise.all([
    crypto.subtle.sign('HMAC', key, enc.encode(provided)),
    crypto.subtle.sign('HMAC', key, enc.encode(expected)),
  ]);
  const bytesA = new Uint8Array(sigA);
  const bytesB = new Uint8Array(sigB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i += 1) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

async function readBoundedJson(
  request: Request,
  maxBytes: number
): Promise<{ ok: true; data: unknown } | { ok: false; status: number; error: string }> {
  const contentType = (request.headers.get('Content-Type') ?? '').toLowerCase();
  if (!contentType.includes('application/json')) {
    return { ok: false, status: 415, error: 'Content-Type must be application/json.' };
  }
  const contentLength = Number(request.headers.get('Content-Length') ?? '0');
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return { ok: false, status: 413, error: 'Request payload is too large.' };
  }
  const reader = request.body?.getReader();
  if (!reader) {
    return { ok: false, status: 400, error: 'Empty request body.' };
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { ok: false, status: 413, error: 'Request payload is too large.' };
      }
      chunks.push(value);
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(merged);
    return { ok: true, data: JSON.parse(text) };
  } catch {
    return { ok: false, status: 400, error: 'Malformed JSON body.' };
  }
}

async function checkAiRateLimit(env: Env, clientIp: string): Promise<boolean> {
  const maxPerWindow = Math.max(5, Math.min(300, Number(env.AI_RATE_LIMIT_PER_10M ?? '40') || 40));
  const windowMs = 10 * 60 * 1000;
  const now = Date.now();
  const bucketKey = `ai:${clientIp.slice(0, 64)}`;

  const existing = await env.DB.prepare(
    'SELECT count, window_start FROM rate_limits WHERE bucket_key = ?'
  )
    .bind(bucketKey)
    .first<{ count: number; window_start: number }>();

  if (!existing || now - existing.window_start >= windowMs) {
    await env.DB.prepare(
      'INSERT INTO rate_limits (bucket_key, count, window_start) VALUES (?, 1, ?) ON CONFLICT(bucket_key) DO UPDATE SET count = 1, window_start = excluded.window_start'
    )
      .bind(bucketKey, now)
      .run();
    return true;
  }

  if (existing.count >= maxPerWindow) {
    return false;
  }

  await env.DB.prepare('UPDATE rate_limits SET count = count + 1 WHERE bucket_key = ?')
    .bind(bucketKey)
    .run();
  return true;
}

function rowToWord(row: WordRow) {
  const safeParse = <T>(raw: string, fallback: T): T => {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  };
  return {
    id: row.id,
    word: row.word,
    partOfSpeech: row.part_of_speech,
    syllables: row.syllables,
    definition: row.definition,
    exampleSentences: safeParse<string[]>(row.example_sentences_json, []),
    distractors: safeParse<string[]>(row.distractors_json, []),
    synonyms: safeParse<string[]>(row.synonyms_json, []),
    antonyms: safeParse<string[]>(row.antonyms_json, []),
    spellingTip: row.spelling_tip,
    tags: safeParse<string[]>(row.tags_json, []),
    progress: safeParse(row.progress_json, defaultWordProgress(row.created_at)),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function generateId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return 'w_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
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
    throw new Error(`Upstream AI service returned status ${res.status}.`);
  }
  return await res.json();
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const allowedOrigins = parseAllowedOrigins(env.ALLOWED_ORIGINS);
    const origin = request.headers.get('Origin');

    // Enforce explicit CORS origin allowlist for browser cross-origin requests
    if (origin && !allowedOrigins.has(origin)) {
      return jsonResponse({ error: 'Origin not permitted.' }, 403, null, allowedOrigins);
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: securityHeaders(origin, allowedOrigins) });
    }

    // Fail-closed authentication: APP_PASSCODE must be configured on deployed Worker
    const expectedPasscode = (env.APP_PASSCODE ?? '').trim();
    if (!expectedPasscode) {
      return jsonResponse(
        { error: 'Server misconfigured: APP_PASSCODE secret must be set.' },
        503,
        origin,
        allowedOrigins
      );
    }

    const authHeader = request.headers.get('Authorization') ?? '';
    const provided = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const authed = provided.length > 0 && (await timingSafePasscodeMatch(provided, expectedPasscode));
    if (!authed) {
      return jsonResponse({ error: 'Invalid or missing family passcode.' }, 401, origin, allowedOrigins);
    }

    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    try {
      if (pathname === '/api/health' && request.method === 'GET') {
        return jsonResponse(
          { ok: true, aiConfigured: Boolean(env.GEMINI_API_KEY?.trim()) },
          200,
          origin,
          allowedOrigins
        );
      }

      // GET /api/words
      if (pathname === '/api/words' && request.method === 'GET') {
        const result = await env.DB.prepare(
          'SELECT * FROM words ORDER BY created_at DESC LIMIT ?'
        )
          .bind(LIMITS.maxWordsTotal)
          .all<WordRow>();
        return jsonResponse(
          { words: (result.results ?? []).map(rowToWord) },
          200,
          origin,
          allowedOrigins
        );
      }

      // POST /api/words
      if (pathname === '/api/words' && request.method === 'POST') {
        const parsed = await readBoundedJson(request, LIMITS.maxJsonBodyBytes);
        if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, origin, allowedOrigins);

        const validated = validateWordPayload(parsed.data);
        if (!validated.ok) return jsonResponse({ error: validated.error }, 400, origin, allowedOrigins);

        const countRow = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM words').first<{ cnt: number }>();
        if ((countRow?.cnt ?? 0) >= LIMITS.maxWordsTotal) {
          return jsonResponse({ error: 'Word limit reached.' }, 400, origin, allowedOrigins);
        }

        const now = new Date().toISOString();
        const id = validated.value.id ?? generateId();
        const progress = defaultWordProgress(now);

        await env.DB.prepare(
          `INSERT INTO words (
            id, word, part_of_speech, syllables, definition,
            example_sentences_json, distractors_json, synonyms_json, antonyms_json,
            spelling_tip, tags_json, progress_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(
            id,
            validated.value.word,
            validated.value.partOfSpeech,
            validated.value.syllables,
            validated.value.definition,
            JSON.stringify(validated.value.exampleSentences),
            JSON.stringify(validated.value.distractors),
            JSON.stringify(validated.value.synonyms),
            JSON.stringify(validated.value.antonyms),
            validated.value.spellingTip,
            JSON.stringify(validated.value.tags),
            JSON.stringify(progress),
            now,
            now
          )
          .run();

        const created = await env.DB.prepare('SELECT * FROM words WHERE id = ?')
          .bind(id)
          .first<WordRow>();
        return jsonResponse(
          { word: created ? rowToWord(created) : null },
          201,
          origin,
          allowedOrigins
        );
      }

      // /api/words/:id and /api/words/:id/progress
      const wordMatch = /^\/api\/words\/([^/]+)(\/progress)?$/.exec(pathname);
      if (wordMatch) {
        const idCheck = validateId(decodeURIComponent(wordMatch[1]));
        if (!idCheck.ok) return jsonResponse({ error: idCheck.error }, 400, origin, allowedOrigins);
        const id = idCheck.value;
        const isProgress = Boolean(wordMatch[2]);

        if (isProgress && request.method === 'PATCH') {
          const parsed = await readBoundedJson(request, LIMITS.maxJsonBodyBytes);
          if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, origin, allowedOrigins);
          const rawProg = (parsed.data as { progress?: unknown })?.progress;
          const progCheck = validateProgress(rawProg);
          if (!progCheck.ok) return jsonResponse({ error: progCheck.error }, 400, origin, allowedOrigins);

          const now = new Date().toISOString();
          const res = await env.DB.prepare(
            'UPDATE words SET progress_json = ?, updated_at = ? WHERE id = ?'
          )
            .bind(JSON.stringify(progCheck.value), now, id)
            .run();
          if ((res.meta?.changes ?? 0) === 0) {
            return jsonResponse({ error: 'Word not found.' }, 404, origin, allowedOrigins);
          }
          const updated = await env.DB.prepare('SELECT * FROM words WHERE id = ?')
            .bind(id)
            .first<WordRow>();
          return jsonResponse(
            { word: updated ? rowToWord(updated) : null },
            200,
            origin,
            allowedOrigins
          );
        }

        if (!isProgress && request.method === 'PUT') {
          const parsed = await readBoundedJson(request, LIMITS.maxJsonBodyBytes);
          if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, origin, allowedOrigins);
          const validated = validateWordPayload(parsed.data);
          if (!validated.ok) return jsonResponse({ error: validated.error }, 400, origin, allowedOrigins);

          const now = new Date().toISOString();
          const res = await env.DB.prepare(
            `UPDATE words SET
              word = ?, part_of_speech = ?, syllables = ?, definition = ?,
              example_sentences_json = ?, distractors_json = ?, synonyms_json = ?,
              antonyms_json = ?, spelling_tip = ?, tags_json = ?, updated_at = ?
            WHERE id = ?`
          )
            .bind(
              validated.value.word,
              validated.value.partOfSpeech,
              validated.value.syllables,
              validated.value.definition,
              JSON.stringify(validated.value.exampleSentences),
              JSON.stringify(validated.value.distractors),
              JSON.stringify(validated.value.synonyms),
              JSON.stringify(validated.value.antonyms),
              validated.value.spellingTip,
              JSON.stringify(validated.value.tags),
              now,
              id
            )
            .run();
          if ((res.meta?.changes ?? 0) === 0) {
            return jsonResponse({ error: 'Word not found.' }, 404, origin, allowedOrigins);
          }
          const updated = await env.DB.prepare('SELECT * FROM words WHERE id = ?')
            .bind(id)
            .first<WordRow>();
          return jsonResponse(
            { word: updated ? rowToWord(updated) : null },
            200,
            origin,
            allowedOrigins
          );
        }

        if (!isProgress && request.method === 'DELETE') {
          await env.DB.prepare('DELETE FROM words WHERE id = ?').bind(id).run();
          return jsonResponse({ deleted: true }, 200, origin, allowedOrigins);
        }
      }

      // AI Endpoints (rate-limited + strictly validated)
      if (pathname.startsWith('/api/ai/') && request.method === 'POST') {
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
        const withinLimit = await checkAiRateLimit(env, clientIp);
        if (!withinLimit) {
          return jsonResponse(
            { error: 'Too many AI requests. Please wait a few minutes and try again.' },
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

          const payload = buildEnrichPayload(wordCheck.value, note);
          const raw = await callGemini(apiKey, env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL, payload);
          const text = extractGeminiText(raw);
          if (!text) return jsonResponse({ error: 'AI returned an empty response.' }, 502, origin, allowedOrigins);

          const validated = validateEnrichmentResponse(JSON.parse(text), wordCheck.value);
          if (!validated.ok) return jsonResponse({ error: validated.error }, 502, origin, allowedOrigins);
          return jsonResponse(validated.value, 200, origin, allowedOrigins);
        }

        if (pathname === '/api/ai/explain') {
          const parsed = await readBoundedJson(request, LIMITS.maxExplainBodyBytes);
          if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, origin, allowedOrigins);
          const reqCheck = validateExplainRequest(parsed.data);
          if (!reqCheck.ok) return jsonResponse({ error: reqCheck.error }, 400, origin, allowedOrigins);

          const payload = buildExplainPayload(
            reqCheck.value.word,
            reqCheck.value.definition,
            reqCheck.value.audioBase64,
            reqCheck.value.mimeType
          );
          const raw = await callGemini(apiKey, env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL, payload);
          const text = extractGeminiText(raw);
          if (!text) return jsonResponse({ error: 'AI returned an empty evaluation.' }, 502, origin, allowedOrigins);

          const validated = validateExplainResponse(JSON.parse(text));
          if (!validated.ok) return jsonResponse({ error: validated.error }, 502, origin, allowedOrigins);
          return jsonResponse(validated.value, 200, origin, allowedOrigins);
        }

        if (pathname === '/api/ai/tts') {
          const parsed = await readBoundedJson(request, LIMITS.maxJsonBodyBytes);
          if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, origin, allowedOrigins);
          const ttsCheck = validateTtsRequest(parsed.data);
          if (!ttsCheck.ok) return jsonResponse({ error: ttsCheck.error }, 400, origin, allowedOrigins);

          const payload = buildTtsPayload(
            ttsCheck.value.text,
            ttsCheck.value.kind,
            ttsCheck.value.voice
          );
          const raw = await callGemini(
            apiKey,
            env.GEMINI_TTS_MODEL || DEFAULT_GEMINI_TTS_MODEL,
            payload
          );
          const audio = extractGeminiAudio(raw);
          if (!audio) return jsonResponse({ error: 'AI did not return audio.' }, 502, origin, allowedOrigins);

          const rawBytes = base64ToBytes(audio.dataBase64);
          const isPcm =
            audio.mimeType.toLowerCase().includes('pcm') ||
            audio.mimeType.toLowerCase().includes('l16');
          const outBytes = isPcm
            ? pcm16ToWav(rawBytes, parsePcmRateFromMime(audio.mimeType), 1)
            : rawBytes;
          const headers = securityHeaders(origin, allowedOrigins);
          headers.set('Content-Type', isPcm ? 'audio/wav' : audio.mimeType);
          headers.set('Cache-Control', 'private, max-age=86400');
          return new Response(outBytes.buffer as ArrayBuffer, { status: 200, headers });
        }
      }

      return jsonResponse({ error: 'Not found.' }, 404, origin, allowedOrigins);
    } catch {
      return jsonResponse({ error: 'Internal server error.' }, 500, origin, allowedOrigins);
    }
  },
};
