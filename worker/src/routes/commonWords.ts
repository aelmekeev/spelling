import {
  LIMITS,
  sanitizePlainText,
  validateId,
  validateWordPayload,
  validateWordText,
} from '../../../shared/validation.ts';
import { rowToCommonWord, safeParse } from '../dbHelpers.ts';
import { generateId, jsonResponse, readBoundedJson } from '../http.ts';
import type { AuthedRequestContext, CommonWordRow } from '../types.ts';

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

  return null;
}
