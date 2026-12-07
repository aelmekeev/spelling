import {
  AUTH_THROTTLE,
  getInviteThrottleBuckets,
  getLoginThrottleBuckets,
  hashPin,
  isAuthAttemptThrottled,
  isReservedUsername,
  signSessionToken,
  timingSafeEqualStrings,
  validateFiveDigitPin,
  validateUsername,
  verifyPin,
} from '../../../shared/auth.ts';
import { countSignupsTodayUtc } from '../dbHelpers.ts';
import { generateId, jsonResponse, readBoundedJson } from '../http.ts';
import type { AuthedRequestContext, RequestContext } from '../types.ts';

async function isAnyAuthBucketThrottled(
  db: D1Database,
  checks: Array<{ key: string; max: number }>
): Promise<boolean> {
  if (checks.length === 0) return false;
  const placeholders = checks.map(() => '?').join(', ');
  const res = await db
    .prepare(
      `SELECT bucket_key, failures, window_start FROM auth_attempts WHERE bucket_key IN (${placeholders})`
    )
    .bind(...checks.map((c) => c.key))
    .all<{ bucket_key: string; failures: number; window_start: number }>();

  const byKey = new Map((res.results ?? []).map((r) => [r.bucket_key, r]));
  const nowMs = Date.now();
  return checks.some((c) => isAuthAttemptThrottled(byKey.get(c.key), c.max, nowMs));
}

async function recordAuthFailures(db: D1Database, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const now = Date.now();
  const windowMs = AUTH_THROTTLE.windowMs;
  const sql = `
    INSERT INTO auth_attempts (bucket_key, failures, window_start)
    VALUES (?, 1, ?)
    ON CONFLICT(bucket_key) DO UPDATE SET
      failures = CASE WHEN ? - window_start >= ? THEN 1 ELSE failures + 1 END,
      window_start = CASE WHEN ? - window_start >= ? THEN ? ELSE window_start END
  `;
  await db.batch(
    keys.map((key) => db.prepare(sql).bind(key, now, now, windowMs, now, windowMs, now))
  );
}

async function clearAuthBuckets(db: D1Database, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const placeholders = keys.map(() => '?').join(', ');
  await db
    .prepare(`DELETE FROM auth_attempts WHERE bucket_key IN (${placeholders})`)
    .bind(...keys)
    .run();
}

export async function handlePublicRoutes(ctx: RequestContext): Promise<Response | null> {
  const {
    request,
    env,
    pathname,
    origin,
    allowedOrigins,
    limits,
    sessionSecret,
    adminUsername,
    adminPin,
    inviteCode,
  } = ctx;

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
      const ip = (request.headers.get('CF-Connecting-IP') ?? 'unknown').slice(0, 64);
      const { ipBucket, globalBucket } = getInviteThrottleBuckets(ip);
      const throttled = await isAnyAuthBucketThrottled(env.DB, [
        { key: ipBucket, max: AUTH_THROTTLE.registerInvitePerIpMax },
        { key: globalBucket, max: AUTH_THROTTLE.registerInviteGlobalMax },
      ]);
      if (throttled) {
        return jsonResponse(
          { error: 'Too many invalid invite code attempts. Please wait 15 minutes and try again.' },
          429,
          origin,
          allowedOrigins
        );
      }

      const provided = typeof body.inviteCode === 'string' ? body.inviteCode.trim() : '';
      if (!provided || !(await timingSafeEqualStrings(provided, inviteCode))) {
        await recordAuthFailures(env.DB, [ipBucket, globalBucket]);
        return jsonResponse({ error: 'Invalid family invite code.' }, 403, origin, allowedOrigins);
      }
      await clearAuthBuckets(env.DB, [ipBucket]);
    }

    const userCheck = validateUsername(body.username);
    if (!userCheck.ok) return jsonResponse({ error: userCheck.error }, 400, origin, allowedOrigins);
    if (isReservedUsername(userCheck.value, adminUsername)) {
      return jsonResponse(
        { error: 'That username is reserved. Please choose another.' },
        400,
        origin,
        allowedOrigins
      );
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
      `INSERT INTO users (id, username, username_lower, pin_salt, pin_hash, token_version, created_at, last_login_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)`
    )
      .bind(id, userCheck.value, lower, saltHex, hashHex, now, now)
      .run();

    const exp = Math.floor(Date.now() / 1000) + 90 * 24 * 3600;
    const token = await signSessionToken(
      { sub: id, username: userCheck.value, role: 'user', readOnly: false, tv: 1, exp },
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
    const { userIpBucket, globalUserBucket, ipBucket } = getLoginThrottleBuckets(lower, ip);

    const throttled = await isAnyAuthBucketThrottled(env.DB, [
      { key: userIpBucket, max: AUTH_THROTTLE.loginPerUserIpMax },
      { key: globalUserBucket, max: AUTH_THROTTLE.loginPerUserGlobalMax },
      { key: ipBucket, max: AUTH_THROTTLE.loginPerIpMax },
    ]);
    if (throttled) {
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
      await clearAuthBuckets(env.DB, [userIpBucket, globalUserBucket]);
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
      'SELECT id, username, pin_salt, pin_hash, token_version FROM users WHERE username_lower = ?'
    )
      .bind(lower)
      .first<{
        id: string;
        username: string;
        pin_salt: string;
        pin_hash: string;
        token_version: number;
      }>();

    if (!userRow || !(await verifyPin(rawPin, userRow.pin_salt, userRow.pin_hash))) {
      await recordAuthFailures(env.DB, [userIpBucket, globalUserBucket, ipBucket]);
      return jsonResponse({ error: 'Invalid username or PIN.' }, 401, origin, allowedOrigins);
    }

    await clearAuthBuckets(env.DB, [userIpBucket, globalUserBucket]);
    const now = new Date().toISOString();
    await env.DB.prepare('UPDATE users SET last_login_at = ? WHERE id = ?')
      .bind(now, userRow.id)
      .run();

    const exp = Math.floor(Date.now() / 1000) + 90 * 24 * 3600;
    const tv = Number(userRow.token_version ?? 1);
    const token = await signSessionToken(
      { sub: userRow.id, username: userRow.username, role: 'user', readOnly: false, tv, exp },
      sessionSecret
    );
    return jsonResponse(
      { token, user: { id: userRow.id, username: userRow.username, role: 'user', readOnly: false } },
      200,
      origin,
      allowedOrigins
    );
  }

  return null;
}

export function handleAuthMeRoute(ctx: AuthedRequestContext): Response | null {
  const { request, pathname, origin, allowedOrigins, session } = ctx;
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
  return null;
}
