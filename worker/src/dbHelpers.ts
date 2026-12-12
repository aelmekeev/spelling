import { utcDayKey } from '../../shared/aiLimits.ts';
import { isTokenVersionValid, verifySessionToken, type SessionPayload } from '../../shared/auth.ts';
import {
  buildUserStatsFromAggregates,
  type ComputedUserStats,
  type StatsPracticeEvent,
} from '../../shared/stats.ts';
import { defaultWordProgress, sanitizePlainText } from '../../shared/validation.ts';
import type { CommonWordRow, Env, PracticeEventRow, UserWordRow } from './types.ts';

export function safeParse<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function parseDefinitions(
  definitionsJson: string | undefined,
  fallbackDef: string
): string[] {
  const parsed = safeParse<string[]>(definitionsJson ?? '[]', []);
  const clean = Array.isArray(parsed)
    ? parsed.filter((d) => typeof d === 'string' && d.trim())
    : [];
  if (clean.length > 0) return clean;
  return fallbackDef && fallbackDef.trim() ? [fallbackDef.trim()] : [];
}

export function rowToUserWord(row: UserWordRow) {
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
    flagged: Boolean(row.flagged),
    flaggedAt: row.flagged_at || undefined,
    audioVersion: Math.max(1, Number(row.audio_version ?? 1)),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function rowToCommonWord(row: CommonWordRow) {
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
    audioVersion: Math.max(1, Number(row.audio_version ?? 1)),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function rowToStatsEvent(ev: PracticeEventRow): StatsPracticeEvent {
  return {
    id: ev.id,
    word: ev.word,
    mode: ev.mode,
    outcome: ev.outcome,
    createdAt: ev.created_at,
  };
}

export async function countSignupsTodayUtc(db: D1Database): Promise<number> {
  const dayStart = `${utcDayKey()}T00:00:00.000Z`;
  const row = await db
    .prepare('SELECT COUNT(*) AS cnt FROM users WHERE created_at >= ?')
    .bind(dayStart)
    .first<{ cnt: number }>();
  return Number(row?.cnt ?? 0);
}

/**
 * Loads accurate all-time, 30-day, and 7-day user stats directly via SQL aggregation
 * (eliminating the previous 500-event cap) while fetching only the latest 25 recent events.
 */
export async function loadUserStatsFromD1(
  db: D1Database,
  userId: string,
  nowMs = Date.now()
): Promise<ComputedUserStats> {
  const cutoff7d = new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString();
  const cutoff30d = new Date(nowMs - 30 * 24 * 60 * 60 * 1000).toISOString();
  const cutoffDailyIso = `${new Date(nowMs - 6 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)}T00:00:00.000Z`;

  const [wordsRes, windowRow, modeRes, dailyRes, recentRes] = await Promise.all([
    db
      .prepare('SELECT id, word, progress_json, created_at FROM user_words WHERE user_id = ?')
      .bind(userId)
      .all<{ id: string; word: string; progress_json: string; created_at: string }>(),
    db
      .prepare(
        `SELECT
           SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS attempts7d,
           COUNT(*) AS attempts30d
         FROM practice_events
         WHERE user_id = ? AND created_at >= ?`
      )
      .bind(cutoff7d, userId, cutoff30d)
      .first<{ attempts7d: number | null; attempts30d: number | null }>(),
    db
      .prepare(
        `SELECT mode, outcome, COUNT(*) AS cnt
         FROM practice_events
         WHERE user_id = ?
         GROUP BY mode, outcome`
      )
      .bind(userId)
      .all<{ mode: string; outcome: string; cnt: number }>(),
    db
      .prepare(
        `SELECT SUBSTR(created_at, 1, 10) AS day, COUNT(*) AS cnt
         FROM practice_events
         WHERE user_id = ? AND created_at >= ?
         GROUP BY SUBSTR(created_at, 1, 10)`
      )
      .bind(userId, cutoffDailyIso)
      .all<{ day: string; cnt: number }>(),
    db
      .prepare(
        `SELECT id, user_id, user_word_id, word, mode, outcome, created_at
         FROM practice_events
         WHERE user_id = ?
         ORDER BY created_at DESC
         LIMIT 25`
      )
      .bind(userId)
      .all<PracticeEventRow>(),
  ]);

  const words = (wordsRes.results ?? []).map((r) => ({
    id: r.id,
    word: r.word,
    progress: safeParse(r.progress_json, defaultWordProgress(r.created_at)),
  }));

  return buildUserStatsFromAggregates(
    words,
    {
      attempts7d: Number(windowRow?.attempts7d ?? 0),
      attempts30d: Number(windowRow?.attempts30d ?? 0),
      modeOutcomes: (modeRes.results ?? []).map((r) => ({
        mode: r.mode,
        outcome: r.outcome,
        count: Number(r.cnt ?? 0),
      })),
      dailyCounts: (dailyRes.results ?? []).map((r) => ({
        date: r.day,
        count: Number(r.cnt ?? 0),
      })),
    },
    (recentRes.results ?? []).map(rowToStatsEvent),
    nowMs
  );
}

/**
 * Builds D1 prepared statements to keep the indexed `common_word_tags` table
 * atomically in sync with a `common_words` row's tags.
 */
export function buildSyncCommonWordTagsStatements(
  db: D1Database,
  commonWordId: string,
  tags: string[]
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [
    db.prepare('DELETE FROM common_word_tags WHERE common_word_id = ?').bind(commonWordId),
  ];
  const seen = new Set<string>();
  for (const rawTag of tags) {
    const clean = sanitizePlainText(rawTag, 32);
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    statements.push(
      db
        .prepare(
          'INSERT OR IGNORE INTO common_word_tags (common_word_id, tag, tag_lower) VALUES (?, ?, ?)'
        )
        .bind(commonWordId, clean, lower)
    );
  }
  return statements;
}

export async function getSession(
  request: Request,
  env: Env,
  sessionSecret: string
): Promise<SessionPayload | null> {
  const auth = request.headers.get('Authorization') ?? '';
  if (!auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  const session = await verifySessionToken(token, sessionSecret);
  if (!session) return null;
  if (session.role === 'user') {
    const row = await env.DB.prepare('SELECT id, token_version FROM users WHERE id = ?')
      .bind(session.sub)
      .first<{ id: string; token_version: number }>();
    if (!row || !isTokenVersionValid(session.tv, row.token_version)) return null;
  } else if (session.role === 'admin_preview') {
    const exists = await env.DB.prepare('SELECT id FROM users WHERE id = ?')
      .bind(session.sub)
      .first<{ id: string }>();
    if (!exists) return null;
  }
  return session;
}
