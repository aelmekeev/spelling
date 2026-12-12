import { hashPin, signSessionToken, validateFiveDigitPin } from '../../../shared/auth.ts';
import { validateId } from '../../../shared/validation.ts';
import { countSignupsTodayUtc, loadUserStatsFromD1 } from '../dbHelpers.ts';
import { jsonResponse, readBoundedJson } from '../http.ts';
import type { AuthedRequestContext } from '../types.ts';

export async function handleAdminRoutes(ctx: AuthedRequestContext): Promise<Response | null> {
  const { request, env, pathname, origin, allowedOrigins, limits, sessionSecret, session } = ctx;

  if (!pathname.startsWith('/api/admin/')) return null;

  if (session.role !== 'admin') {
    return jsonResponse({ error: 'Admin access required.' }, 403, origin, allowedOrigins);
  }

  if (pathname === '/api/admin/users' && request.method === 'GET') {
    const cutoff7d = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

    const [usersRes, flaggedRow, usedToday] = await Promise.all([
      env.DB.prepare(
        `SELECT
           u.id,
           u.username,
           u.created_at,
           u.last_login_at,
           COALESCE(w.word_count, 0) AS word_count,
           COALESCE(w.spelling_mastered, 0) AS spelling_mastered,
           COALESCE(w.meaning_mastered, 0) AS meaning_mastered,
           COALESCE(e.attempts_7d, 0) AS attempts_7d
         FROM users u
         LEFT JOIN (
           SELECT
             user_id,
             COUNT(*) AS word_count,
             SUM(CASE WHEN json_valid(progress_json) AND COALESCE(CAST(json_extract(progress_json, '$.spelling.box') AS INTEGER), 0) >= 3 THEN 1 ELSE 0 END) AS spelling_mastered,
             SUM(CASE WHEN json_valid(progress_json) AND COALESCE(CAST(json_extract(progress_json, '$.meaning.box') AS INTEGER), 0) >= 3 THEN 1 ELSE 0 END) AS meaning_mastered
           FROM user_words
           GROUP BY user_id
         ) w ON w.user_id = u.id
         LEFT JOIN (
           SELECT user_id, COUNT(*) AS attempts_7d
           FROM practice_events
           WHERE created_at >= ?
           GROUP BY user_id
         ) e ON e.user_id = u.id
         ORDER BY u.created_at DESC`
      )
        .bind(cutoff7d)
        .all<{
          id: string;
          username: string;
          created_at: string;
          last_login_at: string | null;
          word_count: number;
          spelling_mastered: number;
          meaning_mastered: number;
          attempts_7d: number;
        }>(),
      env.DB.prepare('SELECT COUNT(*) AS cnt FROM common_words WHERE flagged = 1').first<{
        cnt: number;
      }>(),
      countSignupsTodayUtc(env.DB),
    ]);

    const users = (usersRes.results ?? []).map((u) => ({
      id: u.id,
      username: u.username,
      wordCount: Number(u.word_count ?? 0),
      spellingMastered: Number(u.spelling_mastered ?? 0),
      meaningMastered: Number(u.meaning_mastered ?? 0),
      attempts7d: Number(u.attempts_7d ?? 0),
      createdAt: u.created_at,
      lastLoginAt: u.last_login_at || undefined,
    }));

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
    const idCheck = validateId(decodeURIComponent(adminUserStatsMatch[1]));
    if (!idCheck.ok) return jsonResponse({ error: idCheck.error }, 400, origin, allowedOrigins);
    const uid = idCheck.value;
    const userRow = await env.DB.prepare(
      'SELECT id, username, created_at, last_login_at FROM users WHERE id = ?'
    )
      .bind(uid)
      .first<{ id: string; username: string; created_at: string; last_login_at: string | null }>();
    if (!userRow) return jsonResponse({ error: 'User not found.' }, 404, origin, allowedOrigins);

    const stats = await loadUserStatsFromD1(env.DB, uid);

    return jsonResponse(
      {
        user: {
          id: userRow.id,
          username: userRow.username,
          createdAt: userRow.created_at,
          lastLoginAt: userRow.last_login_at || undefined,
        },
        stats,
      },
      200,
      origin,
      allowedOrigins
    );
  }

  const adminResetPinMatch = /^\/api\/admin\/users\/([^/]+)\/reset-pin$/.exec(pathname);
  if (adminResetPinMatch && request.method === 'POST') {
    const idCheck = validateId(decodeURIComponent(adminResetPinMatch[1]));
    if (!idCheck.ok) return jsonResponse({ error: idCheck.error }, 400, origin, allowedOrigins);
    const parsed = await readBoundedJson(request, 8 * 1024);
    if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, origin, allowedOrigins);
    const pinCheck = validateFiveDigitPin((parsed.data as { pin?: unknown })?.pin);
    if (!pinCheck.ok) return jsonResponse({ error: pinCheck.error }, 400, origin, allowedOrigins);
    const { saltHex, hashHex } = await hashPin(pinCheck.value);
    const res = await env.DB.prepare(
      'UPDATE users SET pin_salt = ?, pin_hash = ?, token_version = token_version + 1 WHERE id = ?'
    )
      .bind(saltHex, hashHex, idCheck.value)
      .run();
    if ((res.meta?.changes ?? 0) === 0) {
      return jsonResponse({ error: 'User not found.' }, 404, origin, allowedOrigins);
    }
    return jsonResponse({ reset: true }, 200, origin, allowedOrigins);
  }

  const adminDeleteUserMatch = /^\/api\/admin\/users\/([^/]+)$/.exec(pathname);
  if (adminDeleteUserMatch && request.method === 'DELETE') {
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

  return null;
}
