import type { WordEntry } from '../../types/word.ts';

const DB_NAME = 'wordbook_11plus_db';
const DB_VERSION = 1;
const WORDS_STORE = 'words';
const AUDIO_STORE = 'audio_cache';

export const AUDIO_CACHE_MAX_ENTRIES = 500;
export const AUDIO_CACHE_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000; // 180 days

interface AudioCacheRow {
  key: string;
  blob: Blob;
  createdAt: number;
}

/**
 * Computes which IndexedDB audio cache keys should be evicted to enforce both
 * max age (TTL) and max entry count (oldest-first).
 */
export function selectAudioKeysToEvict(
  entries: Array<{ key: string; createdAt: number }>,
  options: { maxEntries?: number; maxAgeMs?: number; nowMs?: number } = {}
): string[] {
  const maxEntries = Math.max(1, options.maxEntries ?? AUDIO_CACHE_MAX_ENTRIES);
  const maxAgeMs = Math.max(1, options.maxAgeMs ?? AUDIO_CACHE_MAX_AGE_MS);
  const nowMs = options.nowMs ?? Date.now();
  const cutoff = nowMs - maxAgeMs;

  const toEvict: string[] = [];
  const retained: Array<{ key: string; createdAt: number }> = [];

  for (const entry of entries) {
    if (!Number.isFinite(entry.createdAt) || entry.createdAt < cutoff) {
      toEvict.push(entry.key);
    } else {
      retained.push(entry);
    }
  }

  if (retained.length > maxEntries) {
    retained.sort((a, b) => a.createdAt - b.createdAt);
    const excess = retained.length - maxEntries;
    for (let i = 0; i < excess; i++) {
      toEvict.push(retained[i].key);
    }
  }

  return toEvict;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(WORDS_STORE)) {
        db.createObjectStore(WORDS_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(AUDIO_STORE)) {
        db.createObjectStore(AUDIO_STORE, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
}

export async function idbGetAllWords(): Promise<WordEntry[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(WORDS_STORE, 'readonly');
    const store = tx.objectStore(WORDS_STORE);
    const req = store.getAll();
    req.onsuccess = () => {
      const rows = (req.result as WordEntry[]).sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt)
      );
      resolve(rows);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function idbPutWord(word: WordEntry): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(WORDS_STORE, 'readwrite');
    tx.objectStore(WORDS_STORE).put(word);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function idbPutWords(words: WordEntry[]): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(WORDS_STORE, 'readwrite');
    const store = tx.objectStore(WORDS_STORE);
    for (const w of words) store.put(w);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function idbDeleteWord(id: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(WORDS_STORE, 'readwrite');
    tx.objectStore(WORDS_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function idbGetAudio(key: string): Promise<Blob | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(AUDIO_STORE, 'readonly');
      const req = tx.objectStore(AUDIO_STORE).get(key);
      req.onsuccess = () => {
        const row = req.result as AudioCacheRow | undefined;
        if (!row) {
          resolve(null);
          return;
        }
        if (Date.now() - row.createdAt > AUDIO_CACHE_MAX_AGE_MS) {
          resolve(null);
          return;
        }
        resolve(row.blob);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function idbPutAudio(key: string, blob: Blob): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(AUDIO_STORE, 'readwrite');
      const store = tx.objectStore(AUDIO_STORE);
      const nowMs = Date.now();
      const row: AudioCacheRow = { key, blob, createdAt: nowMs };
      store.put(row);

      const countReq = store.count();
      countReq.onsuccess = () => {
        if (countReq.result <= AUDIO_CACHE_MAX_ENTRIES) return;
        const meta: Array<{ key: string; createdAt: number }> = [];
        const cursorReq = store.openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor) {
            const val = cursor.value as AudioCacheRow;
            meta.push({ key: val.key, createdAt: val.createdAt });
            cursor.continue();
          } else {
            const evictKeys = selectAudioKeysToEvict(meta, { nowMs });
            for (const evictKey of evictKeys) {
              store.delete(evictKey);
            }
          }
        };
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Cache writes are best-effort
  }
}

export async function idbDeleteAudio(key: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(AUDIO_STORE, 'readwrite');
      tx.objectStore(AUDIO_STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Best-effort delete
  }
}

export async function idbClearAudioCache(): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(AUDIO_STORE, 'readwrite');
      tx.objectStore(AUDIO_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Best-effort clear
  }
}
