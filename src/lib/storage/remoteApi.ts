import type { PracticeEventMode } from '../../../shared/spacedRepetition.ts';
import type {
  ExplainVerdict,
  GeminiVoice,
  ValidatedEnrichment,
  ValidatedExplainResult,
  ValidatedWordInput,
  WordProgressInput,
} from '../../../shared/validation.ts';
import type {
  AdminUserSummary,
  AuthUser,
  CommonTagSummary,
  CommonWordEntry,
  UserStats,
  WordEntry,
} from '../../types/word.ts';
import { getActiveAuthToken } from './session.ts';

export interface RemoteClientConfig {
  serverUrl: string;
  token?: string;
}

function normalizeBaseUrl(serverUrl: string): string {
  const trimmed = serverUrl.trim();
  if (!trimmed) return '';
  return trimmed.replace(/\/+$/, '');
}

async function remoteFetch(
  config: RemoteClientConfig,
  path: string,
  init: RequestInit = {},
  timeoutMs = 30000
): Promise<Response> {
  const base = normalizeBaseUrl(config.serverUrl);
  const url = `${base}${path}`;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  const headers = new Headers(init.headers);
  if (!headers.has('Content-Type') && init.body) {
    headers.set('Content-Type', 'application/json');
  }
  const token = (config.token ?? getActiveAuthToken()).trim();
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  try {
    const res = await fetch(url, {
      ...init,
      headers,
      signal: controller.signal,
    });
    if (!res.ok) {
      let msg = `Server error (${res.status})`;
      try {
        const err = (await res.json()) as { error?: string };
        if (err?.error) msg = err.error;
      } catch {
        // Ignore parse error
      }
      const error = new Error(msg) as Error & { status?: number };
      error.status = res.status;
      throw error;
    }
    return res;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Server request timed out. Check your connection.');
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

// Health & Auth
export async function remoteHealthCheck(config: RemoteClientConfig): Promise<{
  ok: boolean;
  aiConfigured: boolean;
  adminConfigured?: boolean;
  inviteRequired?: boolean;
}> {
  const res = await remoteFetch(config, '/api/health', { method: 'GET' }, 8000);
  return (await res.json()) as {
    ok: boolean;
    aiConfigured: boolean;
    adminConfigured?: boolean;
    inviteRequired?: boolean;
  };
}

export async function remoteGetAuthConfig(config: RemoteClientConfig): Promise<{
  inviteRequired: boolean;
  maxNewUsersPerDay: number;
  remainingSignupsToday: number;
}> {
  const res = await remoteFetch(config, '/api/auth/config', { method: 'GET' }, 8000);
  return (await res.json()) as {
    inviteRequired: boolean;
    maxNewUsersPerDay: number;
    remainingSignupsToday: number;
  };
}

export async function remoteRegister(
  config: RemoteClientConfig,
  body: { username: string; pin: string; inviteCode?: string }
): Promise<{ token: string; user: AuthUser }> {
  const res = await remoteFetch(config, '/api/auth/register', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return (await res.json()) as { token: string; user: AuthUser };
}

export async function remoteLogin(
  config: RemoteClientConfig,
  body: { username: string; pin: string }
): Promise<{ token: string; user: AuthUser }> {
  const res = await remoteFetch(config, '/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return (await res.json()) as { token: string; user: AuthUser };
}

export async function remoteGetMe(config: RemoteClientConfig): Promise<{ user: AuthUser }> {
  const res = await remoteFetch(config, '/api/auth/me', { method: 'GET' }, 8000);
  return (await res.json()) as { user: AuthUser };
}

// Common Word Database
export async function remoteLookupCommonWord(
  config: RemoteClientConfig,
  word: string
): Promise<CommonWordEntry | null> {
  const res = await remoteFetch(
    config,
    `/api/common-words/lookup?word=${encodeURIComponent(word)}`,
    { method: 'GET' },
    10000
  );
  const data = (await res.json()) as { match: CommonWordEntry | null };
  return data.match ?? null;
}

export async function remoteListCommonTags(
  config: RemoteClientConfig
): Promise<CommonTagSummary[]> {
  const res = await remoteFetch(config, '/api/common-words/tags', { method: 'GET' }, 10000);
  const data = (await res.json()) as { tags: CommonTagSummary[] };
  return Array.isArray(data.tags) ? data.tags : [];
}

export async function remoteListCommonWordsByTag(
  config: RemoteClientConfig,
  tag: string
): Promise<CommonWordEntry[]> {
  const res = await remoteFetch(
    config,
    `/api/common-words/by-tag?tag=${encodeURIComponent(tag)}`,
    { method: 'GET' },
    10000
  );
  const data = (await res.json()) as { words: CommonWordEntry[] };
  return Array.isArray(data.words) ? data.words : [];
}

export async function remoteBulkAddWordsByTag(
  config: RemoteClientConfig,
  tag: string
): Promise<{
  addedCount: number;
  taggedExistingCount: number;
  skippedCount: number;
  words: WordEntry[];
  updatedWords: WordEntry[];
  previewOnly?: boolean;
}> {
  const res = await remoteFetch(
    config,
    '/api/words/bulk-from-tag',
    {
      method: 'POST',
      body: JSON.stringify({ tag }),
    },
    20000
  );
  return (await res.json()) as {
    addedCount: number;
    taggedExistingCount: number;
    skippedCount: number;
    words: WordEntry[];
    updatedWords: WordEntry[];
    previewOnly?: boolean;
  };
}

export async function remoteFlagCommonWord(
  config: RemoteClientConfig,
  id: string,
  reason: string
): Promise<{ flagged: boolean; previewOnly?: boolean }> {
  const res = await remoteFetch(config, `/api/common-words/${encodeURIComponent(id)}/flag`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
  return (await res.json()) as { flagged: boolean; previewOnly?: boolean };
}

export async function remoteListCommonWords(
  config: RemoteClientConfig
): Promise<CommonWordEntry[]> {
  const res = await remoteFetch(config, '/api/common-words', { method: 'GET' });
  const data = (await res.json()) as { words: CommonWordEntry[] };
  return Array.isArray(data.words) ? data.words : [];
}

export async function remoteSaveCommonWord(
  config: RemoteClientConfig,
  input: ValidatedWordInput,
  existingId?: string
): Promise<CommonWordEntry> {
  const path = existingId
    ? `/api/common-words/${encodeURIComponent(existingId)}`
    : '/api/common-words';
  const method = existingId ? 'PUT' : 'POST';
  const res = await remoteFetch(config, path, { method, body: JSON.stringify(input) });
  const data = (await res.json()) as { word: CommonWordEntry };
  return data.word;
}

export async function remoteDeleteCommonWord(
  config: RemoteClientConfig,
  id: string
): Promise<void> {
  await remoteFetch(config, `/api/common-words/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

// User Notebook & Statistics
export async function remoteListWords(config: RemoteClientConfig): Promise<WordEntry[]> {
  const res = await remoteFetch(config, '/api/words', { method: 'GET' });
  const data = (await res.json()) as { words: WordEntry[] };
  return Array.isArray(data.words) ? data.words : [];
}

export async function remoteSaveWord(
  config: RemoteClientConfig,
  input: ValidatedWordInput & { commonWordId?: string },
  existingId?: string
): Promise<{ word: WordEntry; previewOnly?: boolean }> {
  const path = existingId ? `/api/words/${encodeURIComponent(existingId)}` : '/api/words';
  const method = existingId ? 'PUT' : 'POST';
  const res = await remoteFetch(config, path, {
    method,
    body: JSON.stringify(input),
  });
  return (await res.json()) as { word: WordEntry; previewOnly?: boolean };
}

export async function remoteUpdateProgress(
  config: RemoteClientConfig,
  id: string,
  progress: WordProgressInput,
  event?: { mode: PracticeEventMode; outcome: 'correct' | 'hinted' | 'incorrect' | ExplainVerdict }
): Promise<{ word: WordEntry; previewOnly?: boolean }> {
  const res = await remoteFetch(config, `/api/words/${encodeURIComponent(id)}/progress`, {
    method: 'PATCH',
    body: JSON.stringify({ progress, event }),
  });
  return (await res.json()) as { word: WordEntry; previewOnly?: boolean };
}

export async function remoteDeleteWord(
  config: RemoteClientConfig,
  id: string
): Promise<{ previewOnly?: boolean }> {
  const res = await remoteFetch(config, `/api/words/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  return (await res.json()) as { previewOnly?: boolean };
}

export async function remoteFlagUserWord(
  config: RemoteClientConfig,
  id: string,
  options?: { mode?: PracticeEventMode; reason?: string }
): Promise<{ word: WordEntry; commonFlagged?: boolean; previewOnly?: boolean }> {
  const res = await remoteFetch(config, `/api/words/${encodeURIComponent(id)}/flag`, {
    method: 'POST',
    body: JSON.stringify(options ?? {}),
  });
  return (await res.json()) as {
    word: WordEntry;
    commonFlagged?: boolean;
    previewOnly?: boolean;
  };
}

export async function remoteUnflagUserWord(
  config: RemoteClientConfig,
  id: string
): Promise<{ word: WordEntry; previewOnly?: boolean }> {
  const res = await remoteFetch(config, `/api/words/${encodeURIComponent(id)}/unflag`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  return (await res.json()) as { word: WordEntry; previewOnly?: boolean };
}

export async function remoteGetStats(config: RemoteClientConfig): Promise<UserStats> {
  const res = await remoteFetch(config, '/api/stats', { method: 'GET' });
  const data = (await res.json()) as { stats: UserStats };
  return data.stats;
}

// Admin Endpoints
export async function remoteAdminListUsers(config: RemoteClientConfig): Promise<{
  users: AdminUserSummary[];
  flaggedCommonWordsCount: number;
  maxNewUsersPerDay: number;
  remainingSignupsToday: number;
}> {
  const res = await remoteFetch(config, '/api/admin/users', { method: 'GET' });
  return (await res.json()) as {
    users: AdminUserSummary[];
    flaggedCommonWordsCount: number;
    maxNewUsersPerDay: number;
    remainingSignupsToday: number;
  };
}

export async function remoteAdminGetUserStats(
  config: RemoteClientConfig,
  userId: string
): Promise<{
  user: { id: string; username: string; createdAt: string; lastLoginAt?: string };
  stats: UserStats;
}> {
  const res = await remoteFetch(
    config,
    `/api/admin/users/${encodeURIComponent(userId)}/stats`,
    { method: 'GET' }
  );
  return (await res.json()) as {
    user: { id: string; username: string; createdAt: string; lastLoginAt?: string };
    stats: UserStats;
  };
}

export async function remoteAdminStartPreview(
  config: RemoteClientConfig,
  userId: string
): Promise<{ token: string; user: AuthUser }> {
  const res = await remoteFetch(config, '/api/admin/preview', {
    method: 'POST',
    body: JSON.stringify({ userId }),
  });
  return (await res.json()) as { token: string; user: AuthUser };
}

export async function remoteAdminResetUserPin(
  config: RemoteClientConfig,
  userId: string,
  pin: string
): Promise<void> {
  await remoteFetch(config, `/api/admin/users/${encodeURIComponent(userId)}/reset-pin`, {
    method: 'POST',
    body: JSON.stringify({ pin }),
  });
}

export async function remoteAdminDeleteUser(
  config: RemoteClientConfig,
  userId: string
): Promise<void> {
  await remoteFetch(config, `/api/admin/users/${encodeURIComponent(userId)}`, {
    method: 'DELETE',
  });
}

// AI Endpoints
export async function remoteEnrichWord(
  config: RemoteClientConfig,
  word: string,
  note = ''
): Promise<ValidatedEnrichment> {
  const res = await remoteFetch(
    config,
    '/api/ai/enrich',
    {
      method: 'POST',
      body: JSON.stringify({ word, note }),
    },
    32000
  );
  return (await res.json()) as ValidatedEnrichment;
}

export async function remoteExplainWord(
  config: RemoteClientConfig,
  params: { word: string; definition: string; audioBase64: string; mimeType: string }
): Promise<ValidatedExplainResult> {
  const res = await remoteFetch(
    config,
    '/api/ai/explain',
    {
      method: 'POST',
      body: JSON.stringify(params),
    },
    40000
  );
  return (await res.json()) as ValidatedExplainResult;
}

export async function remoteTts(
  config: RemoteClientConfig,
  params: { text: string; kind: 'word' | 'sentence'; voice: GeminiVoice }
): Promise<Blob> {
  const res = await remoteFetch(
    config,
    '/api/ai/tts',
    {
      method: 'POST',
      body: JSON.stringify(params),
    },
    12000
  );
  return await res.blob();
}

export async function remoteRegenerateTts(
  config: RemoteClientConfig,
  params: { text: string; kind: 'word' | 'sentence'; voice: GeminiVoice; commonWordId?: string }
): Promise<{ blob: Blob; audioVersion: number }> {
  const res = await remoteFetch(
    config,
    '/api/ai/tts/regenerate',
    {
      method: 'POST',
      body: JSON.stringify(params),
    },
    20000
  );
  const rawVer = Number(res.headers.get('X-Audio-Version') ?? '2');
  const audioVersion = Number.isInteger(rawVer) && rawVer >= 1 ? rawVer : 2;
  const blob = await res.blob();
  return { blob, audioVersion };
}
