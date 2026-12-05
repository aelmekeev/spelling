import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openWordbookDb(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS words (
      id TEXT PRIMARY KEY NOT NULL,
      word TEXT NOT NULL,
      part_of_speech TEXT NOT NULL,
      syllables TEXT NOT NULL DEFAULT '',
      definition TEXT NOT NULL DEFAULT '',
      example_sentences_json TEXT NOT NULL DEFAULT '[]',
      distractors_json TEXT NOT NULL DEFAULT '[]',
      synonyms_json TEXT NOT NULL DEFAULT '[]',
      antonyms_json TEXT NOT NULL DEFAULT '[]',
      spelling_tip TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      progress_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_words_created_at ON words (created_at DESC);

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
  return db;
}

function safeParse(raw, fallback) {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function rowToWord(row) {
  if (!row) return null;
  return {
    id: row.id,
    word: row.word,
    partOfSpeech: row.part_of_speech,
    syllables: row.syllables,
    definition: row.definition,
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
