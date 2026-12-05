import type {
  GeminiVoice,
  ValidatedEnrichment,
  ValidatedExplainResult,
  ValidatedWordInput,
  WordProgressInput,
} from '../../../shared/validation.ts';
import type { WordEntry } from '../../types/word.ts';

export interface RemoteClientConfig {
  serverUrl: string;
  passcode: string;
}

function normalizeBaseUrl(serverUrl: string): string {
  const trimmed = serverUrl.trim();
  if (!trimmed) {
    // Same-origin mode (when frontend is served directly by the local Node server)
    return '';
  }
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
  if (config.passcode.trim()) {
    headers.set('Authorization', `Bearer ${config.passcode.trim()}`);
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
      throw new Error(msg);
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

export async function remoteHealthCheck(
  config: RemoteClientConfig
): Promise<{ ok: boolean; aiConfigured: boolean }> {
  const res = await remoteFetch(config, '/api/health', { method: 'GET' }, 8000);
  return (await res.json()) as { ok: boolean; aiConfigured: boolean };
}

export async function remoteListWords(config: RemoteClientConfig): Promise<WordEntry[]> {
  const res = await remoteFetch(config, '/api/words', { method: 'GET' });
  const data = (await res.json()) as { words: WordEntry[] };
  return Array.isArray(data.words) ? data.words : [];
}

export async function remoteSaveWord(
  config: RemoteClientConfig,
  input: ValidatedWordInput,
  existingId?: string
): Promise<WordEntry> {
  const path = existingId ? `/api/words/${encodeURIComponent(existingId)}` : '/api/words';
  const method = existingId ? 'PUT' : 'POST';
  const res = await remoteFetch(config, path, {
    method,
    body: JSON.stringify(input),
  });
  const data = (await res.json()) as { word: WordEntry };
  return data.word;
}

export async function remoteUpdateProgress(
  config: RemoteClientConfig,
  id: string,
  progress: WordProgressInput
): Promise<WordEntry> {
  const res = await remoteFetch(config, `/api/words/${encodeURIComponent(id)}/progress`, {
    method: 'PATCH',
    body: JSON.stringify({ progress }),
  });
  const data = (await res.json()) as { word: WordEntry };
  return data.word;
}

export async function remoteDeleteWord(
  config: RemoteClientConfig,
  id: string
): Promise<void> {
  await remoteFetch(config, `/api/words/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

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
    25000
  );
  return await res.blob();
}
