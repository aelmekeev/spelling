import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openWordbookDb(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY NOT NULL,
      username TEXT NOT NULL,
      username_lower TEXT NOT NULL UNIQUE,
      pin_salt TEXT NOT NULL,
      pin_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_login_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_users_created_at ON users (created_at DESC);

    CREATE TABLE IF NOT EXISTS common_words (
      id TEXT PRIMARY KEY NOT NULL,
      word TEXT NOT NULL,
      word_lower TEXT NOT NULL,
      part_of_speech TEXT NOT NULL,
      syllables TEXT NOT NULL DEFAULT '',
      definition TEXT NOT NULL DEFAULT '',
      definitions_json TEXT NOT NULL DEFAULT '[]',
      example_sentences_json TEXT NOT NULL DEFAULT '[]',
      distractors_json TEXT NOT NULL DEFAULT '[]',
      synonyms_json TEXT NOT NULL DEFAULT '[]',
      antonyms_json TEXT NOT NULL DEFAULT '[]',
      spelling_tip TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      curated_by_admin INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL DEFAULT 'admin',
      flagged INTEGER NOT NULL DEFAULT 0,
      flag_reason TEXT NOT NULL DEFAULT '',
      flagged_by TEXT NOT NULL DEFAULT '',
      flagged_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_common_words_lookup
      ON common_words (word_lower, curated_by_admin DESC, flagged ASC, updated_at DESC);

    CREATE TABLE IF NOT EXISTS user_words (
      id TEXT PRIMARY KEY NOT NULL,
      user_id TEXT NOT NULL,
      common_word_id TEXT,
      word TEXT NOT NULL,
      part_of_speech TEXT NOT NULL,
      syllables TEXT NOT NULL DEFAULT '',
      definition TEXT NOT NULL DEFAULT '',
      definitions_json TEXT NOT NULL DEFAULT '[]',
      example_sentences_json TEXT NOT NULL DEFAULT '[]',
      distractors_json TEXT NOT NULL DEFAULT '[]',
      synonyms_json TEXT NOT NULL DEFAULT '[]',
      antonyms_json TEXT NOT NULL DEFAULT '[]',
      spelling_tip TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      progress_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_user_words_user ON user_words (user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS practice_events (
      id TEXT PRIMARY KEY NOT NULL,
      user_id TEXT NOT NULL,
      user_word_id TEXT NOT NULL,
      word TEXT NOT NULL,
      mode TEXT NOT NULL,
      outcome TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_practice_events_user_time
      ON practice_events (user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS auth_attempts (
      bucket_key TEXT PRIMARY KEY NOT NULL,
      failures INTEGER NOT NULL DEFAULT 0,
      window_start INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ai_usage (
      period_key TEXT PRIMARY KEY NOT NULL,
      total_requests INTEGER NOT NULL DEFAULT 0,
      enrich_requests INTEGER NOT NULL DEFAULT 0,
      tts_requests INTEGER NOT NULL DEFAULT 0,
      explain_requests INTEGER NOT NULL DEFAULT 0,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      estimated_cost_usd REAL NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );
  `);

  ensureSchemaMigrations(db);
  migrateLegacyWordsToCommon(db);
  return db;
}

function ensureSchemaMigrations(db) {
  const cwCols = db.prepare('PRAGMA table_info(common_words)').all();
  if (!cwCols.some((c) => c.name === 'tags_json')) {
    db.exec("ALTER TABLE common_words ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]';");
  }
  if (!cwCols.some((c) => c.name === 'definitions_json')) {
    db.exec("ALTER TABLE common_words ADD COLUMN definitions_json TEXT NOT NULL DEFAULT '[]';");
  }
  const uwCols = db.prepare('PRAGMA table_info(user_words)').all();
  if (!uwCols.some((c) => c.name === 'definitions_json')) {
    db.exec("ALTER TABLE user_words ADD COLUMN definitions_json TEXT NOT NULL DEFAULT '[]';");
  }
}

function migrateLegacyWordsToCommon(db) {
  const legacy = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'words'")
    .get();
  if (!legacy) return;
  const rows = db.prepare('SELECT * FROM words').all();
  if (!rows.length) return;
  const insert = db.prepare(`
    INSERT OR IGNORE INTO common_words (
      id, word, word_lower, part_of_speech, syllables, definition,
      example_sentences_json, distractors_json, synonyms_json, antonyms_json,
      spelling_tip, tags_json, curated_by_admin, created_by, flagged, flag_reason, flagged_by,
      flagged_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'admin', 0, '', '', NULL, ?, ?)
  `);
  for (const r of rows) {
    insert.run(
      r.id,
      r.word,
      String(r.word).trim().toLowerCase(),
      r.part_of_speech,
      r.syllables,
      r.definition,
      r.example_sentences_json,
      r.distractors_json,
      r.synonyms_json,
      r.antonyms_json,
      r.spelling_tip,
      r.tags_json || '[]',
      r.created_at,
      r.updated_at
    );
  }
}

function safeParse(raw, fallback) {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function parseDefinitions(definitionsJson, fallbackDefinition) {
  const parsed = safeParse(definitionsJson, []);
  if (Array.isArray(parsed) && parsed.length > 0) {
    return parsed.filter((d) => typeof d === 'string' && d.trim());
  }
  return fallbackDefinition && String(fallbackDefinition).trim()
    ? [String(fallbackDefinition).trim()]
    : [];
}

export function rowToUserWord(row) {
  if (!row) return null;
  const definitions = parseDefinitions(row.definitions_json, row.definition);
  return {
    id: row.id,
    commonWordId: row.common_word_id || undefined,
    word: row.word,
    partOfSpeech: row.part_of_speech,
    syllables: row.syllables,
    definition: definitions[0] || row.definition || '',
    definitions,
    exampleSentences: safeParse(row.example_sentences_json, []),
    distractors: safeParse(row.distractors_json, []),
    synonyms: safeParse(row.synonyms_json, []),
    antonyms: safeParse(row.antonyms_json, []),
    spellingTip: row.spelling_tip,
    tags: safeParse(row.tags_json, []),
    progress: safeParse(row.progress_json, {
      spelling: { box: 0, streak: 0, attempts: 0, correct: 0, nextReviewAt: row.created_at },
      meaning: { box: 0, streak: 0, attempts: 0, correct: 0, nextReviewAt: row.created_at },
      explain: { attempts: 0 },
    }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function rowToCommonWord(row) {
  if (!row) return null;
  const definitions = parseDefinitions(row.definitions_json, row.definition);
  return {
    id: row.id,
    word: row.word,
    partOfSpeech: row.part_of_speech,
    syllables: row.syllables,
    definition: definitions[0] || row.definition || '',
    definitions,
    exampleSentences: safeParse(row.example_sentences_json, []),
    distractors: safeParse(row.distractors_json, []),
    synonyms: safeParse(row.synonyms_json, []),
    antonyms: safeParse(row.antonyms_json, []),
    spellingTip: row.spelling_tip,
    tags: safeParse(row.tags_json, []),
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
