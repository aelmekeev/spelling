import type { StoredSession } from '../../types/word.ts';

const SESSION_KEY = 'wordbook_11plus_session_v1';

export function loadDeviceSession(): StoredSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredSession;
    if (!parsed?.token || !parsed?.user?.id || !parsed?.user?.username) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveDeviceSession(session: StoredSession): void {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

export function clearDeviceSession(): void {
  localStorage.removeItem(SESSION_KEY);
}

export function getActiveAuthToken(): string {
  return loadDeviceSession()?.token ?? '';
}
