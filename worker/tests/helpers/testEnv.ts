import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../../src/index.ts';
import type { Env } from '../../src/types.ts';

const MIGRATIONS_DIR = new URL('../../migrations/', import.meta.url);

export function loadOrderedMigrations(): Array<{ filename: string; sql: string }> {
  const filenames = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));
  return filenames.map((filename) => ({
    filename,
    sql: readFileSync(new URL(filename, MIGRATIONS_DIR), 'utf8'),
  }));
}

const ORDERED_MIGRATIONS = loadOrderedMigrations();

type SqlParam = string | number | bigint | Uint8Array | null;

function normalizeParam(value: unknown): SqlParam {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') {
    return value;
  }
  if (value instanceof Uint8Array) return value;
  return String(value);
}

function cloneRow<T>(row: unknown): T {
  return Object.assign({}, row) as T;
}

interface InternalStatement {
  sql: string;
  params: SqlParam[];
  bind(...values: unknown[]): InternalStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ success: true; results: T[]; meta: Record<string, unknown> }>;
  run(): Promise<{ success: true; results: []; meta: { changes: number; last_row_id: number } }>;
  raw<T = unknown[]>(): Promise<T[]>;
}

export function createTestD1Database(): { db: D1Database; rawDb: DatabaseSync } {
  const rawDb = new DatabaseSync(':memory:');
  rawDb.exec('PRAGMA foreign_keys = ON;');
  for (const migration of ORDERED_MIGRATIONS) {
    rawDb.exec(migration.sql);
  }

  const makeStatement = (sql: string, params: SqlParam[] = []): InternalStatement => ({
    sql,
    params,
    bind(...values: unknown[]) {
      return makeStatement(sql, values.map(normalizeParam));
    },
    async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
      const stmt = rawDb.prepare(sql);
      const row = stmt.get(...params) as Record<string, unknown> | undefined;
      if (!row) return null;
      const plain = cloneRow<Record<string, unknown>>(row);
      if (colName !== undefined) {
        return (plain[colName] ?? null) as T | null;
      }
      return plain as T;
    },
    async all<T = Record<string, unknown>>() {
      const stmt = rawDb.prepare(sql);
      const rows = stmt.all(...params).map((r) => cloneRow<T>(r));
      return { success: true as const, results: rows, meta: {} };
    },
    async run() {
      const stmt = rawDb.prepare(sql);
      const res = stmt.run(...params);
      return {
        success: true as const,
        results: [] as [],
        meta: {
          changes: Number(res.changes ?? 0),
          last_row_id: Number(res.lastInsertRowid ?? 0),
        },
      };
    },
    async raw<T = unknown[]>() {
      const stmt = rawDb.prepare(sql);
      return stmt.all(...params).map((r) => Object.values(cloneRow<Record<string, unknown>>(r))) as T[];
    },
  });

  const db = {
    prepare(sql: string) {
      return makeStatement(sql);
    },
    async batch(statements: InternalStatement[]) {
      rawDb.exec('BEGIN');
      try {
        const results = [];
        for (const s of statements) {
          const isSelect = /^\s*SELECT\b/i.test(s.sql) || /\bRETURNING\b/i.test(s.sql);
          if (isSelect) {
            results.push(await s.all());
          } else {
            results.push(await s.run());
          }
        }
        rawDb.exec('COMMIT');
        return results;
      } catch (err) {
        rawDb.exec('ROLLBACK');
        throw err;
      }
    },
    async exec(sql: string) {
      rawDb.exec(sql);
      return { count: 1, duration: 0 };
    },
  } as unknown as D1Database;

  return { db, rawDb };
}

export interface MemoryR2Object {
  bytes: Uint8Array;
  contentType: string;
}

export function createMemoryR2Bucket() {
  const store = new Map<string, MemoryR2Object>();

  const toUint8Array = (value: unknown): Uint8Array => {
    if (value instanceof Uint8Array) return new Uint8Array(value);
    if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
    if (ArrayBuffer.isView(value)) {
      return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
    }
    if (typeof value === 'string') return new TextEncoder().encode(value);
    throw new Error('Unsupported R2 put payload in test mock');
  };

  const bucket = {
    async get(key: string) {
      const entry = store.get(key);
      if (!entry) return null;
      const copy = new Uint8Array(entry.bytes);
      return {
        key,
        size: copy.byteLength,
        httpMetadata: { contentType: entry.contentType },
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(copy);
            controller.close();
          },
        }),
        async arrayBuffer() {
          return copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength);
        },
      };
    },
    async put(key: string, value: unknown, options?: { httpMetadata?: { contentType?: string } }) {
      store.set(key, {
        bytes: toUint8Array(value),
        contentType: options?.httpMetadata?.contentType ?? 'application/octet-stream',
      });
      return { key };
    },
    async delete(keys: string | string[]) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) store.delete(k);
    },
  } as unknown as R2Bucket;

  return { bucket, store };
}

export const DEFAULT_TEST_ORIGIN = 'https://wordbook.example';
export const DEFAULT_INVITE_CODE = 'FAMILY-11PLUS';
export const DEFAULT_ADMIN_USERNAME = 'admin';
export const DEFAULT_ADMIN_PIN = '99999';
export const DEFAULT_SESSION_SECRET = 'test-session-secret-0123456789abcdef';

export interface WorkerRequestOptions {
  method?: string;
  body?: unknown;
  token?: string;
  origin?: string | null;
  ip?: string;
  headers?: Record<string, string>;
}

export function createWorkerHarness(envOverrides: Partial<Env> = {}) {
  const { db, rawDb } = createTestD1Database();
  const { bucket, store: r2Store } = createMemoryR2Bucket();

  const env: Env = {
    DB: db,
    AUDIO_CACHE: bucket,
    SESSION_SECRET: DEFAULT_SESSION_SECRET,
    ADMIN_USERNAME: DEFAULT_ADMIN_USERNAME,
    ADMIN_PIN: DEFAULT_ADMIN_PIN,
    FAMILY_INVITE_CODE: DEFAULT_INVITE_CODE,
    ALLOWED_ORIGINS: DEFAULT_TEST_ORIGIN,
    GEMINI_API_KEY: 'test-gemini-key',
    GEMINI_MODEL: 'gemini-3.5-flash-lite',
    GEMINI_TTS_MODEL: 'gemini-3.8-flash-lite-tts',
    GEMINI_TTS_VOICE: 'Kore',
    MAX_NEW_USERS_PER_DAY: '3',
    AI_RATE_LIMIT_PER_10M: '80',
    AI_MAX_DAILY_REQUESTS: '450',
    AI_MAX_MONTHLY_REQUESTS: '4000',
    AI_MAX_MONTHLY_COST_USD: '5.00',
    ...envOverrides,
  };

  async function request(path: string, opts: WorkerRequestOptions = {}): Promise<Response> {
    const headers = new Headers(opts.headers ?? {});
    if (opts.origin !== null) {
      headers.set('Origin', opts.origin ?? DEFAULT_TEST_ORIGIN);
    }
    if (opts.ip) {
      headers.set('CF-Connecting-IP', opts.ip);
    } else if (!headers.has('CF-Connecting-IP')) {
      headers.set('CF-Connecting-IP', '203.0.113.10');
    }
    if (opts.token) {
      headers.set('Authorization', `Bearer ${opts.token}`);
    }
    let bodyStr: string | undefined;
    if (opts.body !== undefined) {
      headers.set('Content-Type', 'application/json');
      bodyStr = JSON.stringify(opts.body);
    }
    const req = new Request(`https://worker.test${path}`, {
      method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
      headers,
      body: bodyStr,
    });
    return worker.fetch(req, env);
  }

  async function json<T = Record<string, unknown>>(
    path: string,
    opts: WorkerRequestOptions = {}
  ): Promise<{ status: number; data: T; response: Response }> {
    const response = await request(path, opts);
    const data = (await response.json()) as T;
    return { status: response.status, data, response };
  }

  async function registerUser(
    username: string,
    pin: string,
    opts: { inviteCode?: string; ip?: string } = {}
  ) {
    return json<{
      token?: string;
      user?: { id: string; username: string; role: string; readOnly: boolean };
      error?: string;
    }>('/api/auth/register', {
      method: 'POST',
      ip: opts.ip,
      body: {
        username,
        pin,
        inviteCode: opts.inviteCode ?? DEFAULT_INVITE_CODE,
      },
    });
  }

  async function login(username: string, pin: string, opts: { ip?: string } = {}) {
    return json<{
      token?: string;
      user?: { id: string; username: string; role: string; readOnly: boolean };
      error?: string;
    }>('/api/auth/login', {
      method: 'POST',
      ip: opts.ip,
      body: { username, pin },
    });
  }

  async function loginAdmin() {
    const res = await login(DEFAULT_ADMIN_USERNAME, DEFAULT_ADMIN_PIN);
    if (res.status !== 200 || !res.data.token) {
      throw new Error(`Admin login failed in test setup: ${res.status} ${JSON.stringify(res.data)}`);
    }
    return res.data.token;
  }

  function close() {
    rawDb.close();
  }

  return { env, rawDb, r2Store, request, json, registerUser, login, loginAdmin, close };
}

export function sampleWordPayload(word: string, overrides: Record<string, unknown> = {}) {
  return {
    word,
    partOfSpeech: 'adjective',
    syllables: word,
    definition: `Clear 11+ definition of ${word}.`,
    definitions: [
      `Clear 11+ definition of ${word}.`,
      `Alternate wording for ${word}.`,
      `Third phrasing for ${word}.`,
    ],
    exampleSentences: [`The student used ${word} in a story.`],
    distractors: [
      'A completely unrelated decoy meaning one.',
      'A completely unrelated decoy meaning two.',
      'A completely unrelated decoy meaning three.',
    ],
    synonyms: ['helpful'],
    antonyms: ['unkind'],
    spellingTip: `Remember the spelling of ${word}.`,
    tags: ['Week 1'],
    ...overrides,
  };
}
