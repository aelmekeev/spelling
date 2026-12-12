-- 0001_initial.sql: Baseline Wordbook 11+ Cloudflare D1 schema.
-- Safe to apply both on fresh databases and on already-provisioned production D1 databases.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY NOT NULL,
  username TEXT NOT NULL,
  username_lower TEXT NOT NULL UNIQUE,
  pin_salt TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  token_version INTEGER NOT NULL DEFAULT 1,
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
  audio_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_common_words_lookup
  ON common_words (word_lower, curated_by_admin DESC, flagged ASC, updated_at DESC);

CREATE TABLE IF NOT EXISTS common_word_tags (
  common_word_id TEXT NOT NULL,
  tag TEXT NOT NULL,
  tag_lower TEXT NOT NULL,
  PRIMARY KEY (common_word_id, tag_lower),
  FOREIGN KEY (common_word_id) REFERENCES common_words(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_common_word_tags_lower
  ON common_word_tags (tag_lower, common_word_id);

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
  flagged INTEGER NOT NULL DEFAULT 0,
  flagged_at TEXT,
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

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key TEXT PRIMARY KEY NOT NULL,
  count INTEGER NOT NULL,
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
