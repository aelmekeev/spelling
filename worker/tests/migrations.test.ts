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
});
