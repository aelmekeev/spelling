import rawLimitsJson from '../../ai-limits.json';
import {
  checkAiBudget,
  emptyBucket,
  estimateCallCostUsd,
  extractTokenUsage,
  normalizeLimitsConfig,
  utcDayKey,
  utcMonthKey,
  type AiEndpointKind,
  type AiLimitsConfig,
  type UsageBucket,
} from '../../shared/aiLimits.ts';
import {
  hashPin,
  isReservedUsername,
  signSessionToken,
  timingSafeEqualStrings,
  validateFiveDigitPin,
  validateUsername,
  verifyPin,
  verifySessionToken,
  type SessionPayload,
} from '../../shared/auth.ts';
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
  AUDIO_CACHE?: R2Bucket;
  GEMINI_API_KEY?: string;
  ADMIN_USERNAME?: string;
  ADMIN_PIN?: string;
  SESSION_SECRET?: string;
  FAMILY_INVITE_CODE?: string;
  ALLOWED_ORIGINS?: string;
  GEMINI_MODEL?: string;
  GEMINI_TTS_MODEL?: string;
  AI_DISABLED?: string;
  MAX_NEW_USERS_PER_DAY?: string;
  AI_RATE_LIMIT_PER_10M?: string;
  AI_MAX_DAILY_REQUESTS?: string;
  AI_MAX_MONTHLY_REQUESTS?: string;
  AI_MAX_MONTHLY_COST_USD?: string;
}

interface UserWordRow {
  id: string;
  user_id: string;
  common_word_id: string | null;
  word: string;
  part_of_speech: string;
  syllables: string;
  definition: string;
  definitions_json?: string;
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

interface CommonWordRow {
  id: string;
  word: string;
  word_lower: string;
  part_of_speech: string;
  syllables: string;
  definition: string;
  definitions_json?: string;
  example_sentences_json: string;
  distractors_json: string;
  synonyms_json: string;
  antonyms_json: string;
  spelling_tip: string;
  tags_json?: string;
  curated_by_admin: number;
  created_by: string;
  flagged: number;
  flag_reason: string;
  flagged_by: string;
  flagged_at: string | null;
  created_at: string;
  updated_at: string;
}

interface PracticeEventRow {
  id: string;
  user_id: string;
  user_word_id: string;
  word: string;
  mode: string;
  outcome: string;
  created_at: string;
}

interface UsageRow {
  total_requests: number;
  enrich_requests: number;
  tts_requests: number;
  explain_requests: number;
  input_tokens: number;
  output_tokens: number;
  estimated_cost_usd: number;
}

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const AUTH_WINDOW_MS = 15 * 60 * 1000;
const VALID_MODES = new Set(['spelling', 'meaning', 'explain']);
const VALID_OUTCOMES = new Set(['correct', 'hinted', 'incorrect', 'spot_on', 'almost', 'not_quite']);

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

function resolveWorkerLimits(env: Env): AiLimitsConfig {
  const base = normalizeLimitsConfig(rawLimitsJson as Partial<AiLimitsConfig>);
  const disabled = String(env.AI_DISABLED ?? '').toLowerCase() === 'true';
  const parseOverride = (raw: string | undefined, fallback: number): number => {
    if (raw === undefined || raw.trim() === '') return fallback;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  return {
    ...base,
    enabled: !disabled && base.enabled,
    maxNewUsersPerDay: Math.max(
      1,
      Math.min(50, parseOverride(env.MAX_NEW_USERS_PER_DAY, base.maxNewUsersPerDay))
    ),
    maxRequestsPerBurstWindow: parseOverride(
      env.AI_RATE_LIMIT_PER_10M,
      base.maxRequestsPerBurstWindow
    ),
    perDay: {
      ...base.perDay,
      totalRequests: parseOverride(env.AI_MAX_DAILY_REQUESTS, base.perDay.totalRequests),
    },
    perMonth: {
      ...base.perMonth,
      totalRequests: parseOverride(env.AI_MAX_MONTHLY_REQUESTS, base.perMonth.totalRequests),
      estimatedCostUsd: parseOverride(env.AI_MAX_MONTHLY_COST_USD, base.perMonth.estimatedCostUsd),
    },
  };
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

function generateId(prefix: string): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return `${prefix}_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function safeParse<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function parseDefinitions(definitionsJson: string | undefined, fallbackDef: string): string[] {
  const parsed = safeParse<string[]>(definitionsJson ?? '[]', []);
  const clean = Array.isArray(parsed) ? parsed.filter((d) => typeof d === 'string' && d.trim()) : [];
  if (clean.length > 0) return clean;
  return fallbackDef && fallbackDef.trim() ? [fallbackDef.trim()] : [];
}

function rowToUserWord(row: UserWordRow) {
  const definitions = parseDefinitions(row.definitions_json, row.definition);
  return {
    id: row.id,
    commonWordId: row.common_word_id || undefined,
    word: row.word,
    partOfSpeech: row.part_of_speech,
    syllables: row.syllables,
    definition: definitions[0] ?? row.definition ?? '',
    definitions,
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

function rowToCommonWord(row: CommonWordRow) {
  const definitions = parseDefinitions(row.definitions_json, row.definition);
  return {
    id: row.id,
    word: row.word,
    partOfSpeech: row.part_of_speech,
    syllables: row.syllables,
    definition: definitions[0] ?? row.definition ?? '',
    definitions,
    exampleSentences: safeParse<string[]>(row.example_sentences_json, []),
    distractors: safeParse<string[]>(row.distractors_json, []),
    synonyms: safeParse<string[]>(row.synonyms_json, []),
    antonyms: safeParse<string[]>(row.antonyms_json, []),
    spellingTip: row.spelling_tip,
    tags: safeParse<string[]>(row.tags_json ?? '[]', []),
    curatedByAdmin: Boolean(row.curated_by_admin),
    createdBy: row.created_by,
    flagged: Boolean(row.flagged),
    flagReason: row.flag_reason || '',
    flaggedBy: row.flagged_by || '',
    flaggedAt: row.flagged_at || undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function computeUserStats(words: ReturnType<typeof rowToUserWord>[], events: PracticeEventRow[]) {
  const mastery = {
    spelling: { new: 0, learning: 0, familiar: 0, mastered: 0 },
    meaning: { new: 0, learning: 0, familiar: 0, mastered: 0 },
  };
  const trickyWords: Array<{
    id: string;
    word: string;
    spellingAttempts: number;
    spellingCorrect: number;
    meaningAttempts: number;
    meaningCorrect: number;
  }> = [];

  const classify = (track?: { attempts: number; box: number }): keyof typeof mastery.spelling => {
    if (!track || track.attempts === 0) return 'new';
    if (track.box <= 1) return 'learning';
    if (track.box === 2) return 'familiar';
    return 'mastered';
  };

  for (const w of words) {
    const sp = w.progress.spelling;
    const mn = w.progress.meaning;
    mastery.spelling[classify(sp)] += 1;
    mastery.meaning[classify(mn)] += 1;
    if ((sp.attempts > 0 && sp.box <= 1) || (mn.attempts > 0 && mn.box <= 1)) {
      trickyWords.push({
        id: w.id,
        word: w.word,
        spellingAttempts: sp.attempts,
        spellingCorrect: sp.correct,
        meaningAttempts: mn.attempts,
        meaningCorrect: mn.correct,
      });
    }
  }
  trickyWords.sort((a, b) => {
    const missA = a.spellingAttempts - a.spellingCorrect + (a.meaningAttempts - a.meaningCorrect);
    const missB = b.spellingAttempts - b.spellingCorrect + (b.meaningAttempts - b.meaningCorrect);
    return missB - missA;
  });

  const nowMs = Date.now();
  const cutoff7d = nowMs - 7 * 24 * 60 * 60 * 1000;
  const cutoff30d = nowMs - 30 * 24 * 60 * 60 * 1000;
  let attempts7d = 0;
  let attempts30d = 0;
  const byMode = {
    spelling: { attempts: 0, confident: 0, hinted: 0, missed: 0 },
    meaning: { attempts: 0, confident: 0, hinted: 0, missed: 0 },
    explain: { attempts: 0, spotOn: 0, almost: 0, notQuite: 0 },
  };

  for (const ev of events) {
    const ts = Date.parse(ev.created_at);
    if (!Number.isNaN(ts)) {
      if (ts >= cutoff7d) attempts7d += 1;
      if (ts >= cutoff30d) attempts30d += 1;
    }
    if (ev.mode === 'spelling' || ev.mode === 'meaning') {
      byMode[ev.mode].attempts += 1;
      if (ev.outcome === 'correct') byMode[ev.mode].confident += 1;
      else if (ev.outcome === 'hinted') byMode[ev.mode].hinted += 1;
      else byMode[ev.mode].missed += 1;
    } else if (ev.mode === 'explain') {
      byMode.explain.attempts += 1;
      if (ev.outcome === 'spot_on') byMode.explain.spotOn += 1;
      else if (ev.outcome === 'almost') byMode.explain.almost += 1;
      else byMode.explain.notQuite += 1;
    }
  }

  return {
    totalWords: words.length,
    mastery,
    attempts7d,
    attempts30d,
    byMode,
    trickyWords: trickyWords.slice(0, 12),
    recentEvents: events.slice(0, 25).map((ev) => ({
      id: ev.id,
      word: ev.word,
      mode: ev.mode,
      outcome: ev.outcome,
      createdAt: ev.created_at,
    })),
  };
}

async function isAuthThrottled(db: D1Database, key: string, maxFailures: number): Promise<boolean> {
  const row = await db
    .prepare('SELECT failures, window_start FROM auth_attempts WHERE bucket_key = ?')
    .bind(key)
    .first<{ failures: number; window_start: number }>();
  if (!row || Date.now() - row.window_start >= AUTH_WINDOW_MS) return false;
  return row.failures >= maxFailures;
}

async function recordAuthFailure(db: D1Database, key: string): Promise<void> {
  const now = Date.now();
  const row = await db
    .prepare('SELECT failures, window_start FROM auth_attempts WHERE bucket_key = ?')
    .bind(key)
    .first<{ failures: number; window_start: number }>();
  if (!row || now - row.window_start >= AUTH_WINDOW_MS) {
    await db
      .prepare(
        'INSERT INTO auth_attempts (bucket_key, failures, window_start) VALUES (?, 1, ?) ON CONFLICT(bucket_key) DO UPDATE SET failures = 1, window_start = excluded.window_start'
      )
      .bind(key, now)
      .run();
  } else {
    await db
      .prepare('UPDATE auth_attempts SET failures = failures + 1 WHERE bucket_key = ?')
      .bind(key)
      .run();
  }
}

async function countSignupsTodayUtc(db: D1Database): Promise<number> {
  const dayStart = `${utcDayKey()}T00:00:00.000Z`;
  const row = await db
    .prepare('SELECT COUNT(*) AS cnt FROM users WHERE created_at >= ?')
    .bind(dayStart)
    .first<{ cnt: number }>();
  return Number(row?.cnt ?? 0);
}

async function getD1UsageBucket(db: D1Database, periodKey: string): Promise<UsageBucket> {
  const row = await db
    .prepare(
      `SELECT total_requests, enrich_requests, tts_requests, explain_requests,
              input_tokens, output_tokens, estimated_cost_usd
       FROM ai_usage WHERE period_key = ?`
    )
    .bind(periodKey)
    .first<UsageRow>();
  if (!row) return emptyBucket();
  return {
    totalRequests: row.total_requests,
    enrichRequests: row.enrich_requests,
    ttsRequests: row.tts_requests,
    explainRequests: row.explain_requests,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    estimatedCostUsd: row.estimated_cost_usd,
  };
}

async function checkWorkerAiBudget(
  env: Env,
  limits: AiLimitsConfig,
  kind: AiEndpointKind
): Promise<{ allowed: boolean; reason?: string }> {
  const now = new Date();
  const dayKey = utcDayKey(now);
  const monthKey = utcMonthKey(now);
  const [day, month] = await Promise.all([
    getD1UsageBucket(env.DB, `day:${dayKey}`),
    getD1UsageBucket(env.DB, `month:${monthKey}`),
  ]);
  return checkAiBudget(
    limits,
    { dayKey, monthKey, day, month, recentTimestamps: [] },
    kind,
    now.getTime()
  );
}

async function recordWorkerAiUsage(
  env: Env,
  limits: AiLimitsConfig,
  kind: AiEndpointKind,
  apiResponse: unknown
): Promise<void> {
  const { inputTokens, outputTokens } = extractTokenUsage(apiResponse);
  const costUsd = estimateCallCostUsd(limits, kind, inputTokens, outputTokens);
  const now = new Date();
  const dayKey = `day:${utcDayKey(now)}`;
  const monthKey = `month:${utcMonthKey(now)}`;
  const updatedAt = now.toISOString();
  const e = kind === 'enrich' ? 1 : 0;
  const t = kind === 'tts' ? 1 : 0;
  const x = kind === 'explain' ? 1 : 0;

  const sql = `
    INSERT INTO ai_usage (
      period_key, total_requests, enrich_requests, tts_requests, explain_requests,
      input_tokens, output_tokens, estimated_cost_usd, updated_at
    ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(period_key) DO UPDATE SET
      total_requests = total_requests + 1,
      enrich_requests = enrich_requests + excluded.enrich_requests,
      tts_requests = tts_requests + excluded.tts_requests,
      explain_requests = explain_requests + excluded.explain_requests,
      input_tokens = input_tokens + excluded.input_tokens,
      output_tokens = output_tokens + excluded.output_tokens,
      estimated_cost_usd = ROUND(estimated_cost_usd + excluded.estimated_cost_usd, 6),
      updated_at = excluded.updated_at
  `;

  await env.DB.batch([
    env.DB.prepare(sql).bind(dayKey, e, t, x, inputTokens, outputTokens, costUsd, updatedAt),
    env.DB.prepare(sql).bind(monthKey, e, t, x, inputTokens, outputTokens, costUsd, updatedAt),
  ]);
}

async function checkAiRateLimit(
  env: Env,
  clientIp: string,
  limits: AiLimitsConfig
): Promise<boolean> {
  const maxPerWindow = Math.max(1, limits.maxRequestsPerBurstWindow);
  const windowMs = limits.burstWindowMinutes * 60 * 1000;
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

  if (existing.count >= maxPerWindow) return false;
  await env.DB.prepare('UPDATE rate_limits SET count = count + 1 WHERE bucket_key = ?')
    .bind(bucketKey)
    .run();
  return true;
}

class UpstreamGeminiError extends Error {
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

async function getSession(
  request: Request,
  env: Env,
  sessionSecret: string
): Promise<SessionPayload | null> {
  const auth = request.headers.get('Authorization') ?? '';
  if (!auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  const session = await verifySessionToken(token, sessionSecret);
  if (!session) return null;
  if (session.role === 'user' || session.role === 'admin_preview') {
    const exists = await env.DB.prepare('SELECT id FROM users WHERE id = ?')
      .bind(session.sub)
      .first<{ id: string }>();
    if (!exists) return null;
  }
  return session;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const allowedOrigins = parseAllowedOrigins(env.ALLOWED_ORIGINS);
    const origin = request.headers.get('Origin');

    if (origin && !allowedOrigins.has(origin)) {
      return jsonResponse({ error: 'Origin not permitted.' }, 403, null, allowedOrigins);
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: securityHeaders(origin, allowedOrigins) });
    }

    const sessionSecret = (env.SESSION_SECRET ?? '').trim();
    const adminUsername = (env.ADMIN_USERNAME ?? 'admin').trim();
    const adminPin = (env.ADMIN_PIN ?? '').trim();
    const inviteCode = (env.FAMILY_INVITE_CODE ?? '').trim();

    if (sessionSecret.length < 16) {
      return jsonResponse(
        { error: 'Server misconfigured: SESSION_SECRET secret must be set (>= 16 chars).' },
        503,
        origin,
        allowedOrigins
      );
    }

    const limits = resolveWorkerLimits(env);
    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    try {
      // Public endpoints
      if (pathname === '/api/health' && request.method === 'GET') {
        return jsonResponse(
          {
            ok: true,
            aiConfigured: Boolean(env.GEMINI_API_KEY?.trim()),
            audioCacheEnabled: Boolean(env.AUDIO_CACHE),
            adminConfigured: Boolean(adminPin),
            inviteRequired: Boolean(inviteCode),
          },
          200,
          origin,
          allowedOrigins
        );
      }

      if (pathname === '/api/auth/config' && request.method === 'GET') {
        const usedToday = await countSignupsTodayUtc(env.DB);
        return jsonResponse(
          {
            inviteRequired: Boolean(inviteCode),
            maxNewUsersPerDay: limits.maxNewUsersPerDay,
            remainingSignupsToday: Math.max(0, limits.maxNewUsersPerDay - usedToday),
          },
          200,
          origin,
          allowedOrigins
        );
      }

      if (pathname === '/api/auth/register' && request.method === 'POST') {
        const parsed = await readBoundedJson(request, 16 * 1024);
        if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, origin, allowedOrigins);
        const body = parsed.data as Record<string, unknown>;

        if (inviteCode) {
          const provided = typeof body.inviteCode === 'string' ? body.inviteCode.trim() : '';
          if (!provided || !(await timingSafeEqualStrings(provided, inviteCode))) {
            return jsonResponse({ error: 'Invalid family invite code.' }, 403, origin, allowedOrigins);
          }
        }

        const userCheck = validateUsername(body.username);
        if (!userCheck.ok) return jsonResponse({ error: userCheck.error }, 400, origin, allowedOrigins);
        if (isReservedUsername(userCheck.value, adminUsername)) {
          return jsonResponse({ error: 'That username is reserved. Please choose another.' }, 400, origin, allowedOrigins);
        }

        const pinCheck = validateFiveDigitPin(body.pin);
        if (!pinCheck.ok) return jsonResponse({ error: pinCheck.error }, 400, origin, allowedOrigins);

        const usedToday = await countSignupsTodayUtc(env.DB);
        if (usedToday >= limits.maxNewUsersPerDay) {
          return jsonResponse(
            { error: `Maximum ${limits.maxNewUsersPerDay} new accounts per day reached. Try again tomorrow.` },
            429,
            origin,
            allowedOrigins
          );
        }

        const lower = userCheck.value.toLowerCase();
        const existing = await env.DB.prepare('SELECT id FROM users WHERE username_lower = ?')
          .bind(lower)
          .first<{ id: string }>();
        if (existing) {
          return jsonResponse({ error: 'That username is already taken.' }, 409, origin, allowedOrigins);
        }

        const id = generateId('u');
        const { saltHex, hashHex } = await hashPin(pinCheck.value);
        const now = new Date().toISOString();

        await env.DB.prepare(
          `INSERT INTO users (id, username, username_lower, pin_salt, pin_hash, created_at, last_login_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(id, userCheck.value, lower, saltHex, hashHex, now, now)
          .run();

        const exp = Math.floor(Date.now() / 1000) + 90 * 24 * 3600;
        const token = await signSessionToken(
          { sub: id, username: userCheck.value, role: 'user', readOnly: false, exp },
          sessionSecret
        );
        return jsonResponse(
          { token, user: { id, username: userCheck.value, role: 'user', readOnly: false } },
          201,
          origin,
          allowedOrigins
        );
      }

      if (pathname === '/api/auth/login' && request.method === 'POST') {
        const parsed = await readBoundedJson(request, 16 * 1024);
        if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, origin, allowedOrigins);
        const body = parsed.data as Record<string, unknown>;
        const rawUser = typeof body.username === 'string' ? body.username.trim() : '';
        const rawPin = typeof body.pin === 'string' ? body.pin.trim() : '';
        if (!rawUser || !rawPin) {
          return jsonResponse({ error: 'Please enter both username and PIN.' }, 400, origin, allowedOrigins);
        }

        const ip = (request.headers.get('CF-Connecting-IP') ?? 'unknown').slice(0, 64);
        const lower = rawUser.toLowerCase();
        const userBucket = `login:${lower}:${ip}`;
        const ipBucket = `login_ip:${ip}`;

        if (
          (await isAuthThrottled(env.DB, userBucket, 5)) ||
          (await isAuthThrottled(env.DB, ipBucket, 15))
        ) {
          return jsonResponse(
            { error: 'Too many failed login attempts. Please wait 15 minutes and try again.' },
            429,
            origin,
            allowedOrigins
          );
        }

        if (
          adminPin &&
          (await timingSafeEqualStrings(lower, adminUsername.toLowerCase())) &&
          (await timingSafeEqualStrings(rawPin, adminPin))
        ) {
          await env.DB.prepare('DELETE FROM auth_attempts WHERE bucket_key = ?').bind(userBucket).run();
          const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
          const token = await signSessionToken(
            { sub: 'admin', username: adminUsername, role: 'admin', readOnly: false, exp },
            sessionSecret
          );
          return jsonResponse(
            { token, user: { id: 'admin', username: adminUsername, role: 'admin', readOnly: false } },
            200,
            origin,
            allowedOrigins
          );
        }

        const userRow = await env.DB.prepare(
          'SELECT id, username, pin_salt, pin_hash FROM users WHERE username_lower = ?'
        )
          .bind(lower)
          .first<{ id: string; username: string; pin_salt: string; pin_hash: string }>();

        if (!userRow || !(await verifyPin(rawPin, userRow.pin_salt, userRow.pin_hash))) {
          await Promise.all([
            recordAuthFailure(env.DB, userBucket),
            recordAuthFailure(env.DB, ipBucket),
          ]);
          return jsonResponse({ error: 'Invalid username or PIN.' }, 401, origin, allowedOrigins);
        }

        await env.DB.prepare('DELETE FROM auth_attempts WHERE bucket_key = ?').bind(userBucket).run();
        const now = new Date().toISOString();
        await env.DB.prepare('UPDATE users SET last_login_at = ? WHERE id = ?')
          .bind(now, userRow.id)
          .run();

        const exp = Math.floor(Date.now() / 1000) + 90 * 24 * 3600;
        const token = await signSessionToken(
          { sub: userRow.id, username: userRow.username, role: 'user', readOnly: false, exp },
          sessionSecret
        );
        return jsonResponse(
          { token, user: { id: userRow.id, username: userRow.username, role: 'user', readOnly: false } },
          200,
          origin,
          allowedOrigins
        );
      }

      // Authenticated endpoints
      const session = await getSession(request, env, sessionSecret);
      if (!session) {
        return jsonResponse({ error: 'Please sign in to continue.' }, 401, origin, allowedOrigins);
      }

      if (pathname === '/api/auth/me' && request.method === 'GET') {
        return jsonResponse(
          {
            user: {
              id: session.sub,
              username: session.username,
              role: session.role,
              readOnly: session.readOnly,
              adminUsername: session.adminUsername,
            },
          },
          200,
          origin,
          allowedOrigins
        );
      }

      // Common words lookup
      if (pathname === '/api/common-words/lookup' && request.method === 'GET') {
        const wordParam = url.searchParams.get('word') ?? '';
        const check = validateWordText(wordParam);
        if (!check.ok) return jsonResponse({ match: null }, 200, origin, allowedOrigins);
        const row = await env.DB.prepare(
          `SELECT * FROM common_words
           WHERE word_lower = ?
           ORDER BY curated_by_admin DESC, flagged ASC, updated_at DESC
           LIMIT 1`
        )
          .bind(check.value.toLowerCase())
          .first<CommonWordRow>();
        return jsonResponse({ match: row ? rowToCommonWord(row) : null }, 200, origin, allowedOrigins);
      }

      // List tags available in the common word database
      if (pathname === '/api/common-words/tags' && request.method === 'GET') {
        const allCommon = await env.DB.prepare(
          'SELECT word_lower, tags_json FROM common_words'
        ).all<{ word_lower: string; tags_json: string }>();

        const userWordSet = new Set<string>();
        if (session.role !== 'admin') {
          const uRes = await env.DB.prepare('SELECT word FROM user_words WHERE user_id = ?')
            .bind(session.sub)
            .all<{ word: string }>();
          for (const u of uRes.results ?? []) {
            userWordSet.add(u.word.trim().toLowerCase());
          }
        }

        const tagMap = new Map<string, { tag: string; words: Set<string>; already: Set<string> }>();
        for (const row of allCommon.results ?? []) {
          const tags = safeParse<string[]>(row.tags_json ?? '[]', []);
          for (const rawTag of tags) {
            const clean = sanitizePlainText(rawTag, 32);
            if (!clean) continue;
            const key = clean.toLowerCase();
            if (!tagMap.has(key)) {
              tagMap.set(key, { tag: clean, words: new Set(), already: new Set() });
            }
            const bucket = tagMap.get(key)!;
            bucket.words.add(row.word_lower);
            if (userWordSet.has(row.word_lower)) {
              bucket.already.add(row.word_lower);
            }
          }
        }

        const tags = [...tagMap.values()]
          .map((b) => ({
            tag: b.tag,
            totalCount: b.words.size,
            alreadyInUserList: b.already.size,
          }))
          .sort((a, b) => a.tag.localeCompare(b.tag));
        return jsonResponse({ tags }, 200, origin, allowedOrigins);
      }

      // Preview common words for a tag
      if (pathname === '/api/common-words/by-tag' && request.method === 'GET') {
        const tagQuery = sanitizePlainText(url.searchParams.get('tag') ?? '', 32).toLowerCase();
        if (!tagQuery) return jsonResponse({ words: [] }, 200, origin, allowedOrigins);
        const res = await env.DB.prepare(
          'SELECT * FROM common_words ORDER BY curated_by_admin DESC, flagged ASC, word_lower ASC LIMIT 2000'
        ).all<CommonWordRow>();
        const seen = new Set<string>();
        const matched: ReturnType<typeof rowToCommonWord>[] = [];
        for (const r of res.results ?? []) {
          const cw = rowToCommonWord(r);
          if (!cw.tags.some((t) => t.toLowerCase() === tagQuery)) continue;
          if (seen.has(r.word_lower)) continue;
          seen.add(r.word_lower);
          matched.push(cw);
        }
        return jsonResponse({ words: matched }, 200, origin, allowedOrigins);
      }

      // Flag a common word for Admin attention
      const flagMatch = /^\/api\/common-words\/([^/]+)\/flag$/.exec(pathname);
      if (flagMatch && request.method === 'POST') {
        const idCheck = validateId(decodeURIComponent(flagMatch[1]));
        if (!idCheck.ok) return jsonResponse({ error: idCheck.error }, 400, origin, allowedOrigins);
        const parsed = await readBoundedJson(request, 8 * 1024);
        if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, origin, allowedOrigins);
        const reason =
          sanitizePlainText((parsed.data as { reason?: unknown })?.reason ?? '', 160) ||
          'Needs admin review';

        if (session.readOnly) {
          return jsonResponse({ previewOnly: true, saved: false, flagged: true }, 200, origin, allowedOrigins);
        }

        const now = new Date().toISOString();
        const res = await env.DB.prepare(
          `UPDATE common_words
           SET flagged = 1, flag_reason = ?, flagged_by = ?, flagged_at = ?, updated_at = ?
           WHERE id = ?`
        )
          .bind(reason, session.username, now, now, idCheck.value)
          .run();
        if ((res.meta?.changes ?? 0) === 0) {
          return jsonResponse({ error: 'Common word not found.' }, 404, origin, allowedOrigins);
        }
        return jsonResponse({ flagged: true }, 200, origin, allowedOrigins);
      }

      // Admin-only Common Words management
      if (pathname === '/api/common-words' && request.method === 'GET') {
        if (session.role !== 'admin') return jsonResponse({ error: 'Admin access required.' }, 403, origin, allowedOrigins);
        const res = await env.DB.prepare(
          'SELECT * FROM common_words ORDER BY flagged DESC, updated_at DESC LIMIT 2000'
        ).all<CommonWordRow>();
        return jsonResponse({ words: (res.results ?? []).map(rowToCommonWord) }, 200, origin, allowedOrigins);
      }

      if (pathname === '/api/common-words' && request.method === 'POST') {
        if (session.role !== 'admin') return jsonResponse({ error: 'Admin access required.' }, 403, origin, allowedOrigins);
        const parsed = await readBoundedJson(request, LIMITS.maxJsonBodyBytes);
        if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, origin, allowedOrigins);
        const validated = validateWordPayload(parsed.data);
        if (!validated.ok) return jsonResponse({ error: validated.error }, 400, origin, allowedOrigins);

        const now = new Date().toISOString();
        const id = generateId('cw');
        await env.DB.prepare(
          `INSERT INTO common_words (
            id, word, word_lower, part_of_speech, syllables, definition, definitions_json,
            example_sentences_json, distractors_json, synonyms_json, antonyms_json,
            spelling_tip, tags_json, curated_by_admin, created_by, flagged, flag_reason, flagged_by,
            flagged_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 0, '', '', NULL, ?, ?)`
        )
          .bind(
            id,
            validated.value.word,
            validated.value.word.toLowerCase(),
            validated.value.partOfSpeech,
            validated.value.syllables,
            validated.value.definition,
            JSON.stringify(validated.value.definitions),
            JSON.stringify(validated.value.exampleSentences),
            JSON.stringify(validated.value.distractors),
            JSON.stringify(validated.value.synonyms),
            JSON.stringify(validated.value.antonyms),
            validated.value.spellingTip,
            JSON.stringify(validated.value.tags),
            session.username,
            now,
            now
          )
          .run();
        const created = await env.DB.prepare('SELECT * FROM common_words WHERE id = ?')
          .bind(id)
          .first<CommonWordRow>();
        return jsonResponse({ word: created ? rowToCommonWord(created) : null }, 201, origin, allowedOrigins);
      }

      const commonWordMatch = /^\/api\/common-words\/([^/]+)$/.exec(pathname);
      if (commonWordMatch) {
        if (session.role !== 'admin') return jsonResponse({ error: 'Admin access required.' }, 403, origin, allowedOrigins);
        const idCheck = validateId(decodeURIComponent(commonWordMatch[1]));
        if (!idCheck.ok) return jsonResponse({ error: idCheck.error }, 400, origin, allowedOrigins);
        const id = idCheck.value;

        if (request.method === 'PUT') {
          const parsed = await readBoundedJson(request, LIMITS.maxJsonBodyBytes);
          if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, origin, allowedOrigins);
          const validated = validateWordPayload(parsed.data);
          if (!validated.ok) return jsonResponse({ error: validated.error }, 400, origin, allowedOrigins);
          const now = new Date().toISOString();
          const res = await env.DB.prepare(
            `UPDATE common_words SET
              word = ?, word_lower = ?, part_of_speech = ?, syllables = ?, definition = ?, definitions_json = ?,
              example_sentences_json = ?, distractors_json = ?, synonyms_json = ?,
              antonyms_json = ?, spelling_tip = ?, tags_json = ?, curated_by_admin = 1,
              flagged = 0, flag_reason = '', flagged_by = '', flagged_at = NULL, updated_at = ?
             WHERE id = ?`
          )
            .bind(
              validated.value.word,
              validated.value.word.toLowerCase(),
              validated.value.partOfSpeech,
              validated.value.syllables,
              validated.value.definition,
              JSON.stringify(validated.value.definitions),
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
            return jsonResponse({ error: 'Common word not found.' }, 404, origin, allowedOrigins);
          }
          const updated = await env.DB.prepare('SELECT * FROM common_words WHERE id = ?')
            .bind(id)
            .first<CommonWordRow>();
          return jsonResponse({ word: updated ? rowToCommonWord(updated) : null }, 200, origin, allowedOrigins);
        }

        if (request.method === 'DELETE') {
          await env.DB.prepare('DELETE FROM common_words WHERE id = ?').bind(id).run();
          return jsonResponse({ deleted: true }, 200, origin, allowedOrigins);
        }
      }

      // Admin User Management & Preview
      if (pathname === '/api/admin/users' && request.method === 'GET') {
        if (session.role !== 'admin') return jsonResponse({ error: 'Admin access required.' }, 403, origin, allowedOrigins);
        const usersRes = await env.DB.prepare(
          'SELECT id, username, created_at, last_login_at FROM users ORDER BY created_at DESC'
        ).all<{ id: string; username: string; created_at: string; last_login_at: string | null }>();
        const cutoff7d = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

        const users = await Promise.all(
          (usersRes.results ?? []).map(async (u) => {
            const [wordsRes, evRow] = await Promise.all([
              env.DB.prepare('SELECT progress_json FROM user_words WHERE user_id = ?')
                .bind(u.id)
                .all<{ progress_json: string }>(),
              env.DB.prepare(
                'SELECT COUNT(*) AS cnt FROM practice_events WHERE user_id = ? AND created_at >= ?'
              )
                .bind(u.id, cutoff7d)
                .first<{ cnt: number }>(),
            ]);
            let spellingMastered = 0;
            let meaningMastered = 0;
            for (const w of wordsRes.results ?? []) {
              const p = safeParse<{ spelling?: { box?: number }; meaning?: { box?: number } }>(
                w.progress_json,
                {}
              );
              if ((p.spelling?.box ?? 0) >= 3) spellingMastered += 1;
              if ((p.meaning?.box ?? 0) >= 3) meaningMastered += 1;
            }
            return {
              id: u.id,
              username: u.username,
              wordCount: (wordsRes.results ?? []).length,
              spellingMastered,
              meaningMastered,
              attempts7d: Number(evRow?.cnt ?? 0),
              createdAt: u.created_at,
              lastLoginAt: u.last_login_at || undefined,
            };
          })
        );

        const [flaggedRow, usedToday] = await Promise.all([
          env.DB.prepare('SELECT COUNT(*) AS cnt FROM common_words WHERE flagged = 1').first<{
            cnt: number;
          }>(),
          countSignupsTodayUtc(env.DB),
        ]);

        return jsonResponse(
          {
            users,
            flaggedCommonWordsCount: Number(flaggedRow?.cnt ?? 0),
            maxNewUsersPerDay: limits.maxNewUsersPerDay,
            remainingSignupsToday: Math.max(0, limits.maxNewUsersPerDay - usedToday),
          },
          200,
          origin,
          allowedOrigins
        );
      }

      const adminUserStatsMatch = /^\/api\/admin\/users\/([^/]+)\/stats$/.exec(pathname);
      if (adminUserStatsMatch && request.method === 'GET') {
        if (session.role !== 'admin') return jsonResponse({ error: 'Admin access required.' }, 403, origin, allowedOrigins);
        const idCheck = validateId(decodeURIComponent(adminUserStatsMatch[1]));
        if (!idCheck.ok) return jsonResponse({ error: idCheck.error }, 400, origin, allowedOrigins);
        const uid = idCheck.value;
        const userRow = await env.DB.prepare(
          'SELECT id, username, created_at, last_login_at FROM users WHERE id = ?'
        )
          .bind(uid)
          .first<{ id: string; username: string; created_at: string; last_login_at: string | null }>();
        if (!userRow) return jsonResponse({ error: 'User not found.' }, 404, origin, allowedOrigins);

        const [wordsRes, eventsRes] = await Promise.all([
          env.DB.prepare('SELECT * FROM user_words WHERE user_id = ? ORDER BY created_at DESC')
            .bind(uid)
            .all<UserWordRow>(),
          env.DB.prepare(
            'SELECT * FROM practice_events WHERE user_id = ? ORDER BY created_at DESC LIMIT 500'
          )
            .bind(uid)
            .all<PracticeEventRow>(),
        ]);

        return jsonResponse(
          {
            user: {
              id: userRow.id,
              username: userRow.username,
              createdAt: userRow.created_at,
              lastLoginAt: userRow.last_login_at || undefined,
            },
            stats: computeUserStats(
              (wordsRes.results ?? []).map(rowToUserWord),
              eventsRes.results ?? []
            ),
          },
          200,
          origin,
          allowedOrigins
        );
      }

      const adminResetPinMatch = /^\/api\/admin\/users\/([^/]+)\/reset-pin$/.exec(pathname);
      if (adminResetPinMatch && request.method === 'POST') {
        if (session.role !== 'admin') return jsonResponse({ error: 'Admin access required.' }, 403, origin, allowedOrigins);
        const idCheck = validateId(decodeURIComponent(adminResetPinMatch[1]));
        if (!idCheck.ok) return jsonResponse({ error: idCheck.error }, 400, origin, allowedOrigins);
        const parsed = await readBoundedJson(request, 8 * 1024);
        if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, origin, allowedOrigins);
        const pinCheck = validateFiveDigitPin((parsed.data as { pin?: unknown })?.pin);
        if (!pinCheck.ok) return jsonResponse({ error: pinCheck.error }, 400, origin, allowedOrigins);
        const { saltHex, hashHex } = await hashPin(pinCheck.value);
        const res = await env.DB.prepare('UPDATE users SET pin_salt = ?, pin_hash = ? WHERE id = ?')
          .bind(saltHex, hashHex, idCheck.value)
          .run();
        if ((res.meta?.changes ?? 0) === 0) {
          return jsonResponse({ error: 'User not found.' }, 404, origin, allowedOrigins);
        }
        return jsonResponse({ reset: true }, 200, origin, allowedOrigins);
      }

      const adminDeleteUserMatch = /^\/api\/admin\/users\/([^/]+)$/.exec(pathname);
      if (adminDeleteUserMatch && request.method === 'DELETE') {
        if (session.role !== 'admin') return jsonResponse({ error: 'Admin access required.' }, 403, origin, allowedOrigins);
        const idCheck = validateId(decodeURIComponent(adminDeleteUserMatch[1]));
        if (!idCheck.ok) return jsonResponse({ error: idCheck.error }, 400, origin, allowedOrigins);
        await env.DB.batch([
          env.DB.prepare('DELETE FROM practice_events WHERE user_id = ?').bind(idCheck.value),
          env.DB.prepare('DELETE FROM user_words WHERE user_id = ?').bind(idCheck.value),
          env.DB.prepare('DELETE FROM users WHERE id = ?').bind(idCheck.value),
        ]);
        return jsonResponse({ deleted: true }, 200, origin, allowedOrigins);
      }

      if (pathname === '/api/admin/preview' && request.method === 'POST') {
        if (session.role !== 'admin') return jsonResponse({ error: 'Admin access required.' }, 403, origin, allowedOrigins);
        const parsed = await readBoundedJson(request, 8 * 1024);
        if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, origin, allowedOrigins);
        const idCheck = validateId((parsed.data as { userId?: unknown })?.userId);
        if (!idCheck.ok) return jsonResponse({ error: idCheck.error }, 400, origin, allowedOrigins);
        const target = await env.DB.prepare('SELECT id, username FROM users WHERE id = ?')
          .bind(idCheck.value)
          .first<{ id: string; username: string }>();
        if (!target) return jsonResponse({ error: 'User not found.' }, 404, origin, allowedOrigins);

        const exp = Math.floor(Date.now() / 1000) + 2 * 3600;
        const token = await signSessionToken(
          {
            sub: target.id,
            username: target.username,
            role: 'admin_preview',
            readOnly: true,
            adminUsername: session.username,
            exp,
          },
          sessionSecret
        );
        return jsonResponse(
          {
            token,
            user: {
              id: target.id,
              username: target.username,
              role: 'admin_preview',
              readOnly: true,
              adminUsername: session.username,
            },
          },
          200,
          origin,
          allowedOrigins
        );
      }

      // User Stats & Words
      if (pathname === '/api/stats' && request.method === 'GET') {
        if (session.role === 'admin') {
          return jsonResponse({ error: 'Use /api/admin/users/:id/stats as Admin.' }, 400, origin, allowedOrigins);
        }
        const [wordsRes, eventsRes] = await Promise.all([
          env.DB.prepare('SELECT * FROM user_words WHERE user_id = ? ORDER BY created_at DESC')
            .bind(session.sub)
            .all<UserWordRow>(),
          env.DB.prepare(
            'SELECT * FROM practice_events WHERE user_id = ? ORDER BY created_at DESC LIMIT 500'
          )
            .bind(session.sub)
            .all<PracticeEventRow>(),
        ]);
        return jsonResponse(
          {
            stats: computeUserStats(
              (wordsRes.results ?? []).map(rowToUserWord),
              eventsRes.results ?? []
            ),
          },
          200,
          origin,
          allowedOrigins
        );
      }

      if (pathname === '/api/words' && request.method === 'GET') {
        if (session.role === 'admin') return jsonResponse({ words: [] }, 200, origin, allowedOrigins);
        const result = await env.DB.prepare(
          'SELECT * FROM user_words WHERE user_id = ? ORDER BY created_at DESC LIMIT ?'
        )
          .bind(session.sub, LIMITS.maxWordsTotal)
          .all<UserWordRow>();
        return jsonResponse(
          { words: (result.results ?? []).map(rowToUserWord) },
          200,
          origin,
          allowedOrigins
        );
      }

      // Bulk-add all common words with a tag into the user's notebook
      if (pathname === '/api/words/bulk-from-tag' && request.method === 'POST') {
        if (session.role === 'admin') {
          return jsonResponse({ error: 'Admin manages words via /api/common-words.' }, 403, origin, allowedOrigins);
        }
        const parsed = await readBoundedJson(request, 16 * 1024);
        if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, origin, allowedOrigins);
        const tag = sanitizePlainText((parsed.data as { tag?: unknown })?.tag ?? '', 32);
        if (!tag) return jsonResponse({ error: 'Please choose a tag.' }, 400, origin, allowedOrigins);
        const tagLower = tag.toLowerCase();

        const [commonRes, existingRes] = await Promise.all([
          env.DB.prepare(
            'SELECT * FROM common_words ORDER BY curated_by_admin DESC, flagged ASC, updated_at DESC LIMIT 2000'
          ).all<CommonWordRow>(),
          env.DB.prepare('SELECT * FROM user_words WHERE user_id = ?')
            .bind(session.sub)
            .all<UserWordRow>(),
        ]);

        const existingByLower = new Map<string, ReturnType<typeof rowToUserWord>>();
        for (const r of existingRes.results ?? []) {
          existingByLower.set(r.word.trim().toLowerCase(), rowToUserWord(r));
        }

        const seenCommon = new Set<string>();
        const toAdd: ReturnType<typeof rowToCommonWord>[] = [];
        const toTagExisting: ReturnType<typeof rowToUserWord>[] = [];
        let skippedCount = 0;

        for (const r of commonRes.results ?? []) {
          const cw = rowToCommonWord(r);
          if (!cw.tags.some((t) => t.toLowerCase() === tagLower)) continue;
          if (seenCommon.has(r.word_lower)) continue;
          seenCommon.add(r.word_lower);

          const owned = existingByLower.get(r.word_lower);
          if (owned) {
            const hasTag = owned.tags.some((t) => t.toLowerCase() === tagLower);
            if (!hasTag && owned.tags.length < 8) {
              toTagExisting.push(owned);
            } else {
              skippedCount += 1;
            }
            continue;
          }
          toAdd.push(cw);
        }

        const now = new Date().toISOString();
        const progress = defaultWordProgress(now);

        if (session.readOnly) {
          const simulated = toAdd.map((cw) => ({
            id: generateId('w'),
            commonWordId: cw.id,
            word: cw.word,
            partOfSpeech: cw.partOfSpeech,
            syllables: cw.syllables,
            definition: cw.definition,
            definitions: cw.definitions,
            exampleSentences: cw.exampleSentences,
            distractors: cw.distractors,
            synonyms: cw.synonyms,
            antonyms: cw.antonyms,
            spellingTip: cw.spellingTip,
            tags: cw.tags.some((t) => t.toLowerCase() === tagLower) ? cw.tags : [...cw.tags, tag],
            progress,
            createdAt: now,
            updatedAt: now,
          }));
          const simulatedUpdated = toTagExisting.map((owned) => ({
            ...owned,
            tags: [...owned.tags, tag],
            updatedAt: now,
          }));
          return jsonResponse(
            {
              previewOnly: true,
              saved: false,
              addedCount: simulated.length,
              taggedExistingCount: simulatedUpdated.length,
              skippedCount,
              words: simulated,
              updatedWords: simulatedUpdated,
            },
            200,
            origin,
            allowedOrigins
          );
        }

        const statements: D1PreparedStatement[] = [];
        const inserted: ReturnType<typeof rowToUserWord>[] = [];
        const updatedWords: ReturnType<typeof rowToUserWord>[] = [];
        const insertSql = `INSERT INTO user_words (
          id, user_id, common_word_id, word, part_of_speech, syllables, definition, definitions_json,
          example_sentences_json, distractors_json, synonyms_json, antonyms_json,
          spelling_tip, tags_json, progress_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
        const updateTagsSql =
          'UPDATE user_words SET tags_json = ?, updated_at = ? WHERE id = ? AND user_id = ?';

        for (const cw of toAdd) {
          const id = generateId('w');
          const finalTags = cw.tags.some((t) => t.toLowerCase() === tagLower)
            ? cw.tags
            : [...cw.tags, tag];
          statements.push(
            env.DB.prepare(insertSql).bind(
              id,
              session.sub,
              cw.id,
              cw.word,
              cw.partOfSpeech,
              cw.syllables,
              cw.definition,
              JSON.stringify(cw.definitions),
              JSON.stringify(cw.exampleSentences),
              JSON.stringify(cw.distractors),
              JSON.stringify(cw.synonyms),
              JSON.stringify(cw.antonyms),
              cw.spellingTip,
              JSON.stringify(finalTags),
              JSON.stringify(progress),
              now,
              now
            )
          );
          inserted.push({
            id,
            commonWordId: cw.id,
            word: cw.word,
            partOfSpeech: cw.partOfSpeech,
            syllables: cw.syllables,
            definition: cw.definition,
            definitions: cw.definitions,
            exampleSentences: cw.exampleSentences,
            distractors: cw.distractors,
            synonyms: cw.synonyms,
            antonyms: cw.antonyms,
            spellingTip: cw.spellingTip,
            tags: finalTags,
            progress,
            createdAt: now,
            updatedAt: now,
          });
        }

        // Only updates tags_json + updated_at; progress_json and practice_events remain untouched
        for (const owned of toTagExisting) {
          const nextTags = [...owned.tags, tag];
          statements.push(
            env.DB.prepare(updateTagsSql).bind(JSON.stringify(nextTags), now, owned.id, session.sub)
          );
          updatedWords.push({ ...owned, tags: nextTags, updatedAt: now });
        }

        if (statements.length > 0) {
          await env.DB.batch(statements);
        }

        return jsonResponse(
          {
            addedCount: inserted.length,
            taggedExistingCount: updatedWords.length,
            skippedCount,
            words: inserted,
            updatedWords,
          },
          201,
          origin,
          allowedOrigins
        );
      }

      if (pathname === '/api/words' && request.method === 'POST') {
        if (session.role === 'admin') {
          return jsonResponse({ error: 'Admin manages words via /api/common-words.' }, 403, origin, allowedOrigins);
        }
        const parsed = await readBoundedJson(request, LIMITS.maxJsonBodyBytes);
        if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, origin, allowedOrigins);
        const validated = validateWordPayload(parsed.data);
        if (!validated.ok) return jsonResponse({ error: validated.error }, 400, origin, allowedOrigins);
        const rawCommonId = (parsed.data as { commonWordId?: unknown })?.commonWordId;
        const commonIdCheck =
          typeof rawCommonId === 'string' && rawCommonId ? validateId(rawCommonId) : null;

        const now = new Date().toISOString();
        const id = generateId('w');
        const progress = defaultWordProgress(now);

        if (session.readOnly) {
          return jsonResponse(
            {
              previewOnly: true,
              saved: false,
              word: { id, ...validated.value, progress, createdAt: now, updatedAt: now },
            },
            200,
            origin,
            allowedOrigins
          );
        }

        let linkedCommonId: string | null = commonIdCheck?.ok ? commonIdCheck.value : null;
        if (!linkedCommonId) {
          const existingCommon = await env.DB.prepare(
            'SELECT id FROM common_words WHERE word_lower = ? LIMIT 1'
          )
            .bind(validated.value.word.toLowerCase())
            .first<{ id: string }>();
          if (existingCommon) {
            linkedCommonId = existingCommon.id;
          } else {
            linkedCommonId = generateId('cw');
            await env.DB.prepare(
              `INSERT INTO common_words (
                id, word, word_lower, part_of_speech, syllables, definition, definitions_json,
                example_sentences_json, distractors_json, synonyms_json, antonyms_json,
                spelling_tip, tags_json, curated_by_admin, created_by, flagged, flag_reason, flagged_by,
                flagged_at, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, '', '', NULL, ?, ?)`
            )
              .bind(
                linkedCommonId,
                validated.value.word,
                validated.value.word.toLowerCase(),
                validated.value.partOfSpeech,
                validated.value.syllables,
                validated.value.definition,
                JSON.stringify(validated.value.definitions),
                JSON.stringify(validated.value.exampleSentences),
                JSON.stringify(validated.value.distractors),
                JSON.stringify(validated.value.synonyms),
                JSON.stringify(validated.value.antonyms),
                validated.value.spellingTip,
                JSON.stringify(validated.value.tags),
                session.username,
                now,
                now
              )
              .run();
          }
        }

        await env.DB.prepare(
          `INSERT INTO user_words (
            id, user_id, common_word_id, word, part_of_speech, syllables, definition, definitions_json,
            example_sentences_json, distractors_json, synonyms_json, antonyms_json,
            spelling_tip, tags_json, progress_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(
            id,
            session.sub,
            linkedCommonId,
            validated.value.word,
            validated.value.partOfSpeech,
            validated.value.syllables,
            validated.value.definition,
            JSON.stringify(validated.value.definitions),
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

        const created = await env.DB.prepare('SELECT * FROM user_words WHERE id = ? AND user_id = ?')
          .bind(id, session.sub)
          .first<UserWordRow>();
        return jsonResponse(
          { word: created ? rowToUserWord(created) : null },
          201,
          origin,
          allowedOrigins
        );
      }

      const wordMatch = /^\/api\/words\/([^/]+)(\/progress)?$/.exec(pathname);
      if (wordMatch) {
        if (session.role === 'admin') {
          return jsonResponse({ error: 'Admin manages words via /api/common-words.' }, 403, origin, allowedOrigins);
        }
        const idCheck = validateId(decodeURIComponent(wordMatch[1]));
        if (!idCheck.ok) return jsonResponse({ error: idCheck.error }, 400, origin, allowedOrigins);
        const id = idCheck.value;
        const isProgress = Boolean(wordMatch[2]);

        if (isProgress && request.method === 'PATCH') {
          const parsed = await readBoundedJson(request, LIMITS.maxJsonBodyBytes);
          if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, origin, allowedOrigins);
          const body = parsed.data as { progress?: unknown; event?: { mode?: string; outcome?: string } };
          const progCheck = validateProgress(body?.progress);
          if (!progCheck.ok) return jsonResponse({ error: progCheck.error }, 400, origin, allowedOrigins);

          const existingRow = await env.DB.prepare(
            'SELECT * FROM user_words WHERE id = ? AND user_id = ?'
          )
            .bind(id, session.sub)
            .first<UserWordRow>();
          if (!existingRow) return jsonResponse({ error: 'Word not found.' }, 404, origin, allowedOrigins);

          if (session.readOnly) {
            return jsonResponse(
              {
                previewOnly: true,
                saved: false,
                word: { ...rowToUserWord(existingRow), progress: progCheck.value },
              },
              200,
              origin,
              allowedOrigins
            );
          }

          const now = new Date().toISOString();
          await env.DB.prepare(
            'UPDATE user_words SET progress_json = ?, updated_at = ? WHERE id = ? AND user_id = ?'
          )
            .bind(JSON.stringify(progCheck.value), now, id, session.sub)
            .run();

          if (
            body.event &&
            typeof body.event.mode === 'string' &&
            typeof body.event.outcome === 'string' &&
            VALID_MODES.has(body.event.mode) &&
            VALID_OUTCOMES.has(body.event.outcome)
          ) {
            const evId = generateId('ev');
            await env.DB.prepare(
              `INSERT INTO practice_events (id, user_id, user_word_id, word, mode, outcome, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)`
            )
              .bind(evId, session.sub, id, existingRow.word, body.event.mode, body.event.outcome, now)
              .run();
          }

          const updated = await env.DB.prepare(
            'SELECT * FROM user_words WHERE id = ? AND user_id = ?'
          )
            .bind(id, session.sub)
            .first<UserWordRow>();
          return jsonResponse(
            { word: updated ? rowToUserWord(updated) : null },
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

          const existingRow = await env.DB.prepare(
            'SELECT * FROM user_words WHERE id = ? AND user_id = ?'
          )
            .bind(id, session.sub)
            .first<UserWordRow>();
          if (!existingRow) return jsonResponse({ error: 'Word not found.' }, 404, origin, allowedOrigins);

          if (session.readOnly) {
            return jsonResponse(
              {
                previewOnly: true,
                saved: false,
                word: { ...rowToUserWord(existingRow), ...validated.value },
              },
              200,
              origin,
              allowedOrigins
            );
          }

          const now = new Date().toISOString();
          await env.DB.prepare(
            `UPDATE user_words SET
              word = ?, part_of_speech = ?, syllables = ?, definition = ?, definitions_json = ?,
              example_sentences_json = ?, distractors_json = ?, synonyms_json = ?,
              antonyms_json = ?, spelling_tip = ?, tags_json = ?, updated_at = ?
             WHERE id = ? AND user_id = ?`
          )
            .bind(
              validated.value.word,
              validated.value.partOfSpeech,
              validated.value.syllables,
              validated.value.definition,
              JSON.stringify(validated.value.definitions),
              JSON.stringify(validated.value.exampleSentences),
              JSON.stringify(validated.value.distractors),
              JSON.stringify(validated.value.synonyms),
              JSON.stringify(validated.value.antonyms),
              validated.value.spellingTip,
              JSON.stringify(validated.value.tags),
              now,
              id,
              session.sub
            )
            .run();
          const updated = await env.DB.prepare(
            'SELECT * FROM user_words WHERE id = ? AND user_id = ?'
          )
            .bind(id, session.sub)
            .first<UserWordRow>();
          return jsonResponse(
            { word: updated ? rowToUserWord(updated) : null },
            200,
            origin,
            allowedOrigins
          );
        }

        if (!isProgress && request.method === 'DELETE') {
          if (session.readOnly) {
            return jsonResponse({ previewOnly: true, saved: false, deleted: false }, 200, origin, allowedOrigins);
          }
          await env.DB.prepare('DELETE FROM user_words WHERE id = ? AND user_id = ?')
            .bind(id, session.sub)
            .run();
          return jsonResponse({ deleted: true }, 200, origin, allowedOrigins);
        }
      }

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

      // AI Proxy Endpoints
      if (pathname.startsWith('/api/ai/') && request.method === 'POST') {
        // Handle TTS first so R2 cache hits succeed immediately without consuming Gemini quota or requiring a Gemini call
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
      }

      return jsonResponse({ error: 'Not found.' }, 404, origin, allowedOrigins);
    } catch (err) {
      if (err instanceof UpstreamGeminiError) {
        if (err.upstreamStatus === 402) {
          return jsonResponse(
            {
              error:
                'Gemini returned 402 (Payment Required). Check that GEMINI_API_KEY belongs to a Google AI Studio project with active prepaid credits/billing.',
            },
            402,
            origin,
            allowedOrigins
          );
        }
        if (err.upstreamStatus === 401 || err.upstreamStatus === 403) {
          return jsonResponse(
            { error: 'Gemini rejected the API key. Check the GEMINI_API_KEY secret.' },
            502,
            origin,
            allowedOrigins
          );
        }
        if (err.upstreamStatus === 429) {
          return jsonResponse(
            { error: 'Gemini upstream rate limit reached. Please wait a moment and try again.' },
            429,
            origin,
            allowedOrigins
          );
        }
      }
      return jsonResponse({ error: 'Internal server error.' }, 500, origin, allowedOrigins);
    }
  },
};
