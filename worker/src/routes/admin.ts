import { hashPin, signSessionToken, validateFiveDigitPin } from '../../../shared/auth.ts';
import { computeUserStats } from '../../../shared/stats.ts';
import { validateId } from '../../../shared/validation.ts';
import {
  countSignupsTodayUtc,
  rowToStatsEvent,
  rowToUserWord,
  safeParse,
} from '../dbHelpers.ts';
import { jsonResponse, readBoundedJson } from '../http.ts';
import type { AuthedRequestContext, PracticeEventRow, UserWordRow } from '../types.ts';

export async function handleAdminRoutes(ctx: AuthedRequestContext): Promise<Response | null> {
  const { request, env, pathname, origin, allowedOrigins, limits, sessionSecret, session } = ctx;

  if (!pathname.startsWith('/api/admin/')) return null;

  if (session.role !== 'admin') {
    return jsonResponse({ error: 'Admin access required.' }, 403, origin, allowedOrigins);
  }

  if (pathname === '/api/admin/users' && request.method === 'GET') {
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
          (eventsRes.results ?? []).map(rowToStatsEvent)
        ),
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
