import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { loadOrderedMigrations } from './helpers/testEnv.ts';

describe('Cloudflare D1 versioned migrations (worker/migrations/)', () => {
  it('uses sequential 4-digit filenames and applies cleanly on a fresh database', () => {
    const migrations = loadOrderedMigrations();
    expect(migrations.length).toBeGreaterThanOrEqual(1);
    expect(migrations[0].filename).toBe('0001_initial.sql');

    const prefixes = new Set<string>();
    for (const m of migrations) {
      expect(m.filename).toMatch(/^\d{4}_[a-z0-9_]+\.sql$/);
      const prefix = m.filename.slice(0, 4);
      expect(prefixes.has(prefix)).toBe(false);
      prefixes.add(prefix);
    }

    const db = new DatabaseSync(':memory:');
    try {
      db.exec('PRAGMA foreign_keys = ON;');
      for (const m of migrations) {
        db.exec(m.sql);
      }
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all()
        .map((row) => String((row as { name: string }).name));

      expect(tables).toEqual([
        'ai_usage',
        'auth_attempts',
        'common_word_tags',
        'common_words',
        'practice_events',
        'rate_limits',
        'user_words',
        'users',
      ]);
    } finally {
      db.close();
    }
  });

  it('keeps 0001_initial.sql idempotent on an already-populated database', () => {
    const [initial] = loadOrderedMigrations();
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('PRAGMA foreign_keys = ON;');
      db.exec(initial.sql);
      db.prepare(
        `INSERT INTO users (id, username, username_lower, pin_salt, pin_hash, token_version, created_at)
         VALUES ('u_1', 'maya', 'maya', 'salt', 'hash', 1, '2026-12-12T00:00:00.000Z')`
      ).run();

      // Re-applying 0001_initial.sql must not fail or drop existing rows
      db.exec(initial.sql);

      const user = db.prepare('SELECT username FROM users WHERE id = ?').get('u_1') as
        | { username: string }
        | undefined;
      expect(user?.username).toBe('maya');
    } finally {
      db.close();
    }
  });

  it('deduplicates pre-existing common_words and user_words safely in 0002_uniqueness_constraints.sql', () => {
    const migrations = loadOrderedMigrations();
    const m1 = migrations.find((m) => m.filename === '0001_initial.sql')!;
    const m2 = migrations.find((m) => m.filename === '0002_uniqueness_constraints.sql')!;
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('PRAGMA foreign_keys = ON;');
      db.exec(m1.sql);

      // Seed user + 2 duplicate common_words (one admin-curated, one student-contributed) + tags + user_words
      db.prepare(
        `INSERT INTO users (id, username, username_lower, pin_salt, pin_hash, token_version, created_at)
         VALUES ('u_1', 'maya', 'maya', 'salt', 'hash', 1, '2026-12-12T00:00:00.000Z')`
      ).run();
      db.prepare(
        `INSERT INTO common_words (id, word, word_lower, part_of_speech, curated_by_admin, created_at, updated_at)
         VALUES ('cw_admin', 'benevolent', 'benevolent', 'adjective', 1, '2026-12-10T00:00:00.000Z', '2026-12-11T00:00:00.000Z'),
                ('cw_dup', 'Benevolent', 'benevolent', 'adjective', 0, '2026-12-12T00:00:00.000Z', '2026-12-12T00:00:00.000Z')`
      ).run();
      db.prepare(
        `INSERT INTO common_word_tags (common_word_id, tag, tag_lower)
         VALUES ('cw_admin', 'Pack A', 'pack a'), ('cw_dup', 'Pack B', 'pack b')`
      ).run();
      db.prepare(
        `INSERT INTO user_words (id, user_id, common_word_id, word, part_of_speech, progress_json, created_at, updated_at)
         VALUES ('uw_old', 'u_1', 'cw_dup', 'benevolent', 'adjective', '{}', '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z'),
                ('uw_new', 'u_1', 'cw_dup', 'Benevolent', 'adjective', '{}', '2026-12-11T00:00:00.000Z', '2026-12-12T00:00:00.000Z')`
      ).run();

      // Apply 0002 migration
      db.exec(m2.sql);

      // Only the curated common_word remains, with BOTH tags preserved
      const commonRows = db.prepare('SELECT id FROM common_words').all() as Array<{ id: string }>;
      expect(commonRows.map((r) => r.id)).toEqual(['cw_admin']);

      const tags = db
        .prepare('SELECT tag FROM common_word_tags WHERE common_word_id = ? ORDER BY tag')
        .all('cw_admin') as Array<{ tag: string }>;
      expect(tags.map((t) => t.tag)).toEqual(['Pack A', 'Pack B']);

      // Only the newest user_word remains, re-pointed to cw_admin
      const userWords = db
        .prepare('SELECT id, common_word_id FROM user_words')
        .all() as Array<{ id: string; common_word_id: string }>;
      expect(userWords).toEqual([{ id: 'uw_new', common_word_id: 'cw_admin' }]);

      // Unique constraints now block duplicate inserts
      expect(() =>
        db
          .prepare(
            `INSERT INTO common_words (id, word, word_lower, part_of_speech, created_at, updated_at)
             VALUES ('cw_3', 'benevolent', 'benevolent', 'adjective', '2026-12-12T00:00:00.000Z', '2026-12-12T00:00:00.000Z')`
          )
          .run()
      ).toThrow(/UNIQUE/);
    } finally {
      db.close();
    }
  });
});
