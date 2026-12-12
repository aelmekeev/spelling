import { utcDayKey } from '../../shared/aiLimits.ts';
import { isTokenVersionValid, verifySessionToken, type SessionPayload } from '../../shared/auth.ts';
import type { StatsPracticeEvent } from '../../shared/stats.ts';
import { defaultWordProgress } from '../../shared/validation.ts';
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
