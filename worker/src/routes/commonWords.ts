import {
  LIMITS,
  sanitizePlainText,
  validateId,
  validateWordPayload,
  validateWordText,
  type ValidatedWordInput,
} from '../../../shared/validation.ts';
import { buildSyncCommonWordTagsStatements, rowToCommonWord } from '../dbHelpers.ts';
import { generateId, jsonResponse, readBoundedJson } from '../http.ts';
import type { AuthedRequestContext, CommonWordRow } from '../types.ts';

/**
 * Builds a D1 statement that automatically propagates curated `common_words`
 * content updates to linked (and matching unlinked) `user_words` rows while
 * strictly preserving each student's `progress_json` and personal `tags_json`,
 * clearing any student flag now that Admin has fixed the word, and guarding
 * against unique-index collisions if a student separately owns the renamed word.
 */
function buildSyncUserWordsFromCommonStatement(
  db: D1Database,
  commonWordId: string,
  validated: ValidatedWordInput,
  matchWordLowers: [string, string],
  now: string
): D1PreparedStatement {
  const newWordLower = validated.word.trim().toLowerCase();
  return db
    .prepare(
      `UPDATE user_words SET
         common_word_id = ?,
         word = CASE
           WHEN NOT EXISTS (
             SELECT 1 FROM user_words uw2
             WHERE uw2.user_id = user_words.user_id
               AND uw2.id != user_words.id
               AND LOWER(TRIM(uw2.word)) = ?
           ) THEN ?
           ELSE word
         END,
         part_of_speech = ?,
         syllables = ?,
         definition = ?,
         definitions_json = ?,
         example_sentences_json = ?,
         distractors_json = ?,
         synonyms_json = ?,
         antonyms_json = ?,
         spelling_tip = ?,
         flagged = 0,
         flagged_at = NULL,
         updated_at = ?
       WHERE common_word_id = ?
          OR (common_word_id IS NULL AND LOWER(TRIM(word)) IN (?, ?))`
    )
    .bind(
      commonWordId,
      newWordLower,
      validated.word,
      validated.partOfSpeech,
      validated.syllables,
      validated.definition,
      JSON.stringify(validated.definitions),
      JSON.stringify(validated.exampleSentences),
      JSON.stringify(validated.distractors),
      JSON.stringify(validated.synonyms),
      JSON.stringify(validated.antonyms),
      validated.spellingTip,
      now,
      commonWordId,
      matchWordLowers[0],
      matchWordLowers[1]
    );
}

export async function handleCommonWordRoutes(ctx: AuthedRequestContext): Promise<Response | null> {
  const { request, env, url, pathname, origin, allowedOrigins, session } = ctx;

  if (!pathname.startsWith('/api/common-words')) return null;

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

  // List tags available in the common word database via indexed common_word_tags table
  if (pathname === '/api/common-words/tags' && request.method === 'GET') {
    const res =
      session.role === 'admin'
        ? await env.DB.prepare(
            `SELECT
               MIN(cwt.tag) AS tag,
               COUNT(DISTINCT cw.word_lower) AS total_count,
               0 AS already_count
             FROM common_word_tags cwt
             JOIN common_words cw ON cw.id = cwt.common_word_id
             GROUP BY cwt.tag_lower
             ORDER BY tag COLLATE NOCASE ASC`
          ).all<{ tag: string; total_count: number; already_count: number }>()
        : await env.DB.prepare(
            `SELECT
               MIN(cwt.tag) AS tag,
               COUNT(DISTINCT cw.word_lower) AS total_count,
               COUNT(DISTINCT CASE WHEN uw.word_lower IS NOT NULL THEN cw.word_lower END) AS already_count
             FROM common_word_tags cwt
             JOIN common_words cw ON cw.id = cwt.common_word_id
             LEFT JOIN (
               SELECT DISTINCT LOWER(TRIM(word)) AS word_lower
               FROM user_words
               WHERE user_id = ?
             ) uw ON uw.word_lower = cw.word_lower
             GROUP BY cwt.tag_lower
             ORDER BY tag COLLATE NOCASE ASC`
          )
            .bind(session.sub)
            .all<{ tag: string; total_count: number; already_count: number }>();

    const tags = (res.results ?? []).map((row) => ({
      tag: row.tag,
      totalCount: Number(row.total_count ?? 0),
      alreadyInUserList: Number(row.already_count ?? 0),
    }));
    return jsonResponse({ tags }, 200, origin, allowedOrigins);
  }

  // Preview common words for a tag via indexed common_word_tags lookup
  if (pathname === '/api/common-words/by-tag' && request.method === 'GET') {
    const tagQuery = sanitizePlainText(url.searchParams.get('tag') ?? '', 32).toLowerCase();
    if (!tagQuery) return jsonResponse({ words: [] }, 200, origin, allowedOrigins);
    const res = await env.DB.prepare(
      `SELECT cw.*
       FROM common_word_tags cwt
       JOIN common_words cw ON cw.id = cwt.common_word_id
       WHERE cwt.tag_lower = ?
       ORDER BY cw.curated_by_admin DESC, cw.flagged ASC, cw.word_lower ASC`
    )
      .bind(tagQuery)
      .all<CommonWordRow>();
    const seen = new Set<string>();
    const matched: ReturnType<typeof rowToCommonWord>[] = [];
    for (const r of res.results ?? []) {
      if (seen.has(r.word_lower)) continue;
      seen.add(r.word_lower);
      matched.push(rowToCommonWord(r));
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
    if (session.role !== 'admin') {
      return jsonResponse({ error: 'Admin access required.' }, 403, origin, allowedOrigins);
    }
    const res = await env.DB.prepare(
      'SELECT * FROM common_words ORDER BY flagged DESC, updated_at DESC LIMIT 2000'
    ).all<CommonWordRow>();
    return jsonResponse({ words: (res.results ?? []).map(rowToCommonWord) }, 200, origin, allowedOrigins);
  }

  if (pathname === '/api/common-words' && request.method === 'POST') {
    if (session.role !== 'admin') {
      return jsonResponse({ error: 'Admin access required.' }, 403, origin, allowedOrigins);
    }
    const parsed = await readBoundedJson(request, LIMITS.maxJsonBodyBytes);
    if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, origin, allowedOrigins);
    const validated = validateWordPayload(parsed.data);
    if (!validated.ok) return jsonResponse({ error: validated.error }, 400, origin, allowedOrigins);

    const wordLower = validated.value.word.toLowerCase();
    const existing = await env.DB.prepare('SELECT id FROM common_words WHERE word_lower = ?')
      .bind(wordLower)
      .first<{ id: string }>();
    if (existing) {
      return jsonResponse(
        { error: `"${validated.value.word}" already exists in the common word database.` },
        409,
        origin,
        allowedOrigins
      );
    }

    const now = new Date().toISOString();
    const id = generateId('cw');
    let syncedUserWordsCount = 0;
    try {
      const batchResults = await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO common_words (
            id, word, word_lower, part_of_speech, syllables, definition, definitions_json,
            example_sentences_json, distractors_json, synonyms_json, antonyms_json,
            spelling_tip, tags_json, curated_by_admin, created_by, flagged, flag_reason, flagged_by,
            flagged_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 0, '', '', NULL, ?, ?)`
        ).bind(
          id,
          validated.value.word,
          wordLower,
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
        ),
        ...buildSyncCommonWordTagsStatements(env.DB, id, validated.value.tags),
        buildSyncUserWordsFromCommonStatement(
          env.DB,
          id,
          validated.value,
          [wordLower, wordLower],
          now
        ),
      ]);
      const syncResult = batchResults[batchResults.length - 1];
      syncedUserWordsCount = Number(syncResult?.meta?.changes ?? 0);
    } catch (err) {
      if (err instanceof Error && /UNIQUE constraint failed/i.test(err.message)) {
        return jsonResponse(
          { error: `"${validated.value.word}" already exists in the common word database.` },
          409,
          origin,
          allowedOrigins
        );
      }
      throw err;
    }
    const created = await env.DB.prepare('SELECT * FROM common_words WHERE id = ?')
      .bind(id)
      .first<CommonWordRow>();
    return jsonResponse(
      { word: created ? rowToCommonWord(created) : null, syncedUserWordsCount },
      201,
      origin,
      allowedOrigins
    );
  }

  const commonWordMatch = /^\/api\/common-words\/([^/]+)$/.exec(pathname);
  if (commonWordMatch) {
    if (session.role !== 'admin') {
      return jsonResponse({ error: 'Admin access required.' }, 403, origin, allowedOrigins);
    }
    const idCheck = validateId(decodeURIComponent(commonWordMatch[1]));
    if (!idCheck.ok) return jsonResponse({ error: idCheck.error }, 400, origin, allowedOrigins);
    const id = idCheck.value;

    if (request.method === 'PUT') {
      const parsed = await readBoundedJson(request, LIMITS.maxJsonBodyBytes);
      if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, origin, allowedOrigins);
      const validated = validateWordPayload(parsed.data);
      if (!validated.ok) return jsonResponse({ error: validated.error }, 400, origin, allowedOrigins);
      const existingRow = await env.DB.prepare(
        'SELECT id, word_lower FROM common_words WHERE id = ?'
      )
        .bind(id)
        .first<{ id: string; word_lower: string }>();
      if (!existingRow) {
        return jsonResponse({ error: 'Common word not found.' }, 404, origin, allowedOrigins);
      }
      const wordLower = validated.value.word.toLowerCase();
      const conflict = await env.DB.prepare(
        'SELECT id FROM common_words WHERE word_lower = ? AND id != ?'
      )
        .bind(wordLower, id)
        .first<{ id: string }>();
      if (conflict) {
        return jsonResponse(
          { error: `"${validated.value.word}" already exists in the common word database.` },
          409,
          origin,
          allowedOrigins
        );
      }
      const now = new Date().toISOString();
      const batchResults = await env.DB.batch([
        env.DB.prepare(
          `UPDATE common_words SET
            word = ?, word_lower = ?, part_of_speech = ?, syllables = ?, definition = ?, definitions_json = ?,
            example_sentences_json = ?, distractors_json = ?, synonyms_json = ?,
            antonyms_json = ?, spelling_tip = ?, tags_json = ?, curated_by_admin = 1,
            flagged = 0, flag_reason = '', flagged_by = '', flagged_at = NULL, updated_at = ?
           WHERE id = ?`
        ).bind(
          validated.value.word,
          wordLower,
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
        ),
        ...buildSyncCommonWordTagsStatements(env.DB, id, validated.value.tags),
        buildSyncUserWordsFromCommonStatement(
          env.DB,
          id,
          validated.value,
          [existingRow.word_lower, wordLower],
          now
        ),
      ]);
      const syncResult = batchResults[batchResults.length - 1];
      const syncedUserWordsCount = Number(syncResult?.meta?.changes ?? 0);
      const updated = await env.DB.prepare('SELECT * FROM common_words WHERE id = ?')
        .bind(id)
        .first<CommonWordRow>();
      return jsonResponse(
        { word: updated ? rowToCommonWord(updated) : null, syncedUserWordsCount },
        200,
        origin,
        allowedOrigins
      );
    }

    if (request.method === 'DELETE') {
      await env.DB.batch([
        env.DB.prepare('DELETE FROM common_word_tags WHERE common_word_id = ?').bind(id),
        env.DB.prepare('DELETE FROM common_words WHERE id = ?').bind(id),
      ]);
      return jsonResponse({ deleted: true }, 200, origin, allowedOrigins);
    }
  }

  return null;
}
