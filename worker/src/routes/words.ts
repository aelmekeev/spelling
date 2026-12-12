import {
  updateWordProgressForMode,
  type PracticeEventMode,
  type PracticeEventOutcome,
} from '../../../shared/spacedRepetition.ts';
import {
  defaultWordProgress,
  LIMITS,
  sanitizePlainText,
  validateId,
  validateProgress,
  validateWordPayload,
} from '../../../shared/validation.ts';
import {
  buildSyncCommonWordTagsStatements,
  loadUserStatsFromD1,
  rowToCommonWord,
  rowToUserWord,
} from '../dbHelpers.ts';
import { generateId, jsonResponse, readBoundedJson } from '../http.ts';
import type {
  AuthedRequestContext,
  CommonWordRow,
  UserWordRow,
} from '../types.ts';

const VALID_MODES = new Set([
  'spelling',
  'meaning',
  'explain',
  'cloze_choice',
  'cloze_spelling',
  'synonym_antonym',
]);
const VALID_OUTCOMES = new Set(['correct', 'hinted', 'incorrect', 'spot_on', 'almost', 'not_quite']);

export async function handleWordRoutes(ctx: AuthedRequestContext): Promise<Response | null> {
  const { request, env, pathname, origin, allowedOrigins, session } = ctx;

  if (pathname === '/api/stats' && request.method === 'GET') {
    if (session.role === 'admin') {
      return jsonResponse({ error: 'Use /api/admin/users/:id/stats as Admin.' }, 400, origin, allowedOrigins);
    }
    const stats = await loadUserStatsFromD1(env.DB, session.sub);
    return jsonResponse({ stats }, 200, origin, allowedOrigins);
  }

  if (!pathname.startsWith('/api/words')) return null;

  if (pathname === '/api/words' && request.method === 'GET') {
    if (session.role === 'admin') return jsonResponse({ words: [] }, 200, origin, allowedOrigins);
    const result = await env.DB.prepare(
      `SELECT
         uw.*,
         COALESCE(
           (SELECT cw.audio_version FROM common_words cw WHERE cw.id = uw.common_word_id),
           (SELECT MAX(cw2.audio_version) FROM common_words cw2 WHERE cw2.word_lower = LOWER(uw.word)),
           1
         ) AS audio_version
       FROM user_words uw
       WHERE uw.user_id = ?
       ORDER BY uw.created_at DESC
       LIMIT ?`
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
        `SELECT cw.*
         FROM common_word_tags cwt
         JOIN common_words cw ON cw.id = cwt.common_word_id
         WHERE cwt.tag_lower = ?
         ORDER BY cw.curated_by_admin DESC, cw.flagged ASC, cw.updated_at DESC`
      )
        .bind(tagLower)
        .all<CommonWordRow>(),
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

    const existingCount = (existingRes.results ?? []).length;
    const remainingSlots = Math.max(0, LIMITS.maxWordsTotal - existingCount);
    if (toAdd.length > remainingSlots) {
      return jsonResponse(
        {
          error: `Adding ${toAdd.length} words would exceed the ${LIMITS.maxWordsTotal}-word notebook limit (${remainingSlots} slots remaining).`,
        },
        400,
        origin,
        allowedOrigins
      );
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
        flagged: false,
        flaggedAt: undefined,
        audioVersion: cw.audioVersion,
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
        flagged: false,
        flaggedAt: undefined,
        audioVersion: cw.audioVersion,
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

    const wordLower = validated.value.word.trim().toLowerCase();
    const [countRow, existingUserWord] = await Promise.all([
      env.DB.prepare('SELECT COUNT(*) AS cnt FROM user_words WHERE user_id = ?')
        .bind(session.sub)
        .first<{ cnt: number }>(),
      env.DB.prepare(
        'SELECT id FROM user_words WHERE user_id = ? AND LOWER(TRIM(word)) = ? LIMIT 1'
      )
        .bind(session.sub, wordLower)
        .first<{ id: string }>(),
    ]);
    if (existingUserWord) {
      return jsonResponse(
        { error: `"${validated.value.word}" is already in your word list.` },
        409,
        origin,
        allowedOrigins
      );
    }
    if (Number(countRow?.cnt ?? 0) >= LIMITS.maxWordsTotal) {
      return jsonResponse(
        { error: `Maximum of ${LIMITS.maxWordsTotal} words in your notebook reached.` },
        400,
        origin,
        allowedOrigins
      );
    }

    let linkedCommonId: string | null = commonIdCheck?.ok ? commonIdCheck.value : null;
    if (!linkedCommonId) {
      const existingCommon = await env.DB.prepare(
        'SELECT id FROM common_words WHERE word_lower = ? LIMIT 1'
      )
        .bind(wordLower)
        .first<{ id: string }>();
      if (existingCommon) {
        linkedCommonId = existingCommon.id;
      } else {
        linkedCommonId = generateId('cw');
        await env.DB.batch([
          env.DB.prepare(
            `INSERT OR IGNORE INTO common_words (
              id, word, word_lower, part_of_speech, syllables, definition, definitions_json,
              example_sentences_json, distractors_json, synonyms_json, antonyms_json,
              spelling_tip, tags_json, curated_by_admin, created_by, flagged, flag_reason, flagged_by,
              flagged_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, '', '', NULL, ?, ?)`
          ).bind(
            linkedCommonId,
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
          ...buildSyncCommonWordTagsStatements(env.DB, linkedCommonId, validated.value.tags),
        ]);
        const canonicalCommon = await env.DB.prepare(
          'SELECT id FROM common_words WHERE word_lower = ? LIMIT 1'
        )
          .bind(wordLower)
          .first<{ id: string }>();
        if (canonicalCommon) linkedCommonId = canonicalCommon.id;
      }
    }

    try {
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
    } catch (err) {
      if (err instanceof Error && /UNIQUE constraint failed/i.test(err.message)) {
        return jsonResponse(
          { error: `"${validated.value.word}" is already in your word list.` },
          409,
          origin,
          allowedOrigins
        );
      }
      throw err;
    }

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

  const wordMatch = /^\/api\/words\/([^/]+)(\/progress|\/flag|\/unflag)?$/.exec(pathname);
  if (wordMatch) {
    if (session.role === 'admin') {
      return jsonResponse({ error: 'Admin manages words via /api/common-words.' }, 403, origin, allowedOrigins);
    }
    const idCheck = validateId(decodeURIComponent(wordMatch[1]));
    if (!idCheck.ok) return jsonResponse({ error: idCheck.error }, 400, origin, allowedOrigins);
    const id = idCheck.value;
    const subAction = wordMatch[2] ?? '';
    const isProgress = subAction === '/progress';

    if (subAction === '/flag' && request.method === 'POST') {
      const parsed = await readBoundedJson(request, 8 * 1024);
      if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, origin, allowedOrigins);
      const body = parsed.data as { reason?: unknown; mode?: unknown };
      const modeRaw = typeof body?.mode === 'string' && VALID_MODES.has(body.mode) ? body.mode : '';
      const defaultReason = modeRaw
        ? `Flagged during ${modeRaw} practice`
        : 'Flagged during practice';
      const reason = sanitizePlainText(body?.reason ?? '', 160) || defaultReason;

      const existingRow = await env.DB.prepare(
        'SELECT * FROM user_words WHERE id = ? AND user_id = ?'
      )
        .bind(id, session.sub)
        .first<UserWordRow>();
      if (!existingRow) return jsonResponse({ error: 'Word not found.' }, 404, origin, allowedOrigins);

      const now = new Date().toISOString();
      if (session.readOnly) {
        return jsonResponse(
          {
            previewOnly: true,
            saved: false,
            word: { ...rowToUserWord(existingRow), flagged: true, flaggedAt: now },
            commonFlagged: false,
          },
          200,
          origin,
          allowedOrigins
        );
      }

      await env.DB.prepare(
        'UPDATE user_words SET flagged = 1, flagged_at = ?, updated_at = ? WHERE id = ? AND user_id = ?'
      )
        .bind(now, now, id, session.sub)
        .run();

      // Also flag the corresponding common_words entry so Admin is notified
      let commonFlagged = false;
      let targetCommonId = existingRow.common_word_id;
      if (!targetCommonId) {
        const matchCommon = await env.DB.prepare(
          'SELECT id FROM common_words WHERE word_lower = ? ORDER BY curated_by_admin DESC, updated_at DESC LIMIT 1'
        )
          .bind(existingRow.word.trim().toLowerCase())
          .first<{ id: string }>();
        targetCommonId = matchCommon?.id ?? null;
      }
      if (targetCommonId) {
        const cRes = await env.DB.prepare(
          `UPDATE common_words
           SET flagged = 1, flag_reason = ?, flagged_by = ?, flagged_at = ?, updated_at = ?
           WHERE id = ?`
        )
          .bind(reason, session.username, now, now, targetCommonId)
          .run();
        commonFlagged = (cRes.meta?.changes ?? 0) > 0;
      }

      const updated = await env.DB.prepare(
        'SELECT * FROM user_words WHERE id = ? AND user_id = ?'
      )
        .bind(id, session.sub)
        .first<UserWordRow>();
      return jsonResponse(
        { word: updated ? rowToUserWord(updated) : null, commonFlagged },
        200,
        origin,
        allowedOrigins
      );
    }

    if (subAction === '/unflag' && request.method === 'POST') {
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
            word: { ...rowToUserWord(existingRow), flagged: false, flaggedAt: undefined },
          },
          200,
          origin,
          allowedOrigins
        );
      }

      const now = new Date().toISOString();
      await env.DB.prepare(
        'UPDATE user_words SET flagged = 0, flagged_at = NULL, updated_at = ? WHERE id = ? AND user_id = ?'
      )
        .bind(now, id, session.sub)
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

    if (isProgress && request.method === 'PATCH') {
      const parsed = await readBoundedJson(request, LIMITS.maxJsonBodyBytes);
      if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, origin, allowedOrigins);
      const body = parsed.data as { progress?: unknown; event?: { mode?: string; outcome?: string } };

      const hasValidEvent = Boolean(
        body?.event &&
          typeof body.event.mode === 'string' &&
          typeof body.event.outcome === 'string' &&
          VALID_MODES.has(body.event.mode) &&
          VALID_OUTCOMES.has(body.event.outcome)
      );

      let fallbackProgress: ReturnType<typeof defaultWordProgress> | null = null;
      if (!hasValidEvent) {
        const progCheck = validateProgress(body?.progress);
        if (!progCheck.ok) return jsonResponse({ error: progCheck.error }, 400, origin, allowedOrigins);
        fallbackProgress = progCheck.value;
      }

      const existingRow = await env.DB.prepare(
        'SELECT * FROM user_words WHERE id = ? AND user_id = ?'
      )
        .bind(id, session.sub)
        .first<UserWordRow>();
      if (!existingRow) return jsonResponse({ error: 'Word not found.' }, 404, origin, allowedOrigins);

      const existingWord = rowToUserWord(existingRow);
      const nowDate = new Date();
      const now = nowDate.toISOString();
      // Authoritative server-side Leitner transition when practice event (mode, outcome) is provided
      const nextProgress = hasValidEvent
        ? updateWordProgressForMode(
            existingWord.progress,
            body.event!.mode as PracticeEventMode,
            body.event!.outcome as PracticeEventOutcome,
            nowDate
          )
        : fallbackProgress!;

      if (session.readOnly) {
        return jsonResponse(
          {
            previewOnly: true,
            saved: false,
            word: { ...existingWord, progress: nextProgress },
          },
          200,
          origin,
          allowedOrigins
        );
      }

      await env.DB.prepare(
        'UPDATE user_words SET progress_json = ?, updated_at = ? WHERE id = ? AND user_id = ?'
      )
        .bind(JSON.stringify(nextProgress), now, id, session.sub)
        .run();

      if (hasValidEvent) {
        const evId = generateId('ev');
        await env.DB.prepare(
          `INSERT INTO practice_events (id, user_id, user_word_id, word, mode, outcome, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(evId, session.sub, id, existingRow.word, body.event!.mode, body.event!.outcome, now)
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

    if (!subAction && request.method === 'PUT') {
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
            word: { ...rowToUserWord(existingRow), ...validated.value, flagged: false, flaggedAt: undefined },
          },
          200,
          origin,
          allowedOrigins
        );
      }

      const conflict = await env.DB.prepare(
        'SELECT id FROM user_words WHERE user_id = ? AND LOWER(TRIM(word)) = ? AND id != ? LIMIT 1'
      )
        .bind(session.sub, validated.value.word.trim().toLowerCase(), id)
        .first<{ id: string }>();
      if (conflict) {
        return jsonResponse(
          { error: `"${validated.value.word}" is already in your word list.` },
          409,
          origin,
          allowedOrigins
        );
      }

      const now = new Date().toISOString();
      await env.DB.prepare(
        `UPDATE user_words SET
          word = ?, part_of_speech = ?, syllables = ?, definition = ?, definitions_json = ?,
          example_sentences_json = ?, distractors_json = ?, synonyms_json = ?,
          antonyms_json = ?, spelling_tip = ?, tags_json = ?,
          flagged = 0, flagged_at = NULL, updated_at = ?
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

    if (!subAction && request.method === 'DELETE') {
      if (session.readOnly) {
        return jsonResponse({ previewOnly: true, saved: false, deleted: false }, 200, origin, allowedOrigins);
      }
      await env.DB.prepare('DELETE FROM user_words WHERE id = ? AND user_id = ?')
        .bind(id, session.sub)
        .run();
      return jsonResponse({ deleted: true }, 200, origin, allowedOrigins);
    }
  }

  return null;
}
