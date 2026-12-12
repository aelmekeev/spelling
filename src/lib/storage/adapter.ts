import type { PracticeEventMode } from '../../../shared/spacedRepetition.ts';
import { computeUserStats } from '../../../shared/stats.ts';
import {
  defaultWordProgress,
  validateWordPayload,
  type ExplainVerdict,
  type GeminiVoice,
  type ValidatedEnrichment,
  type ValidatedExplainResult,
  type ValidatedWordInput,
  type WordProgressInput,
} from '../../../shared/validation.ts';
import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type CommonWordEntry,
  type PracticeEventRecord,
  type UserStats,
  type WordEntry,
} from '../../types/word.ts';
import { directGeminiEnrich, directGeminiExplain, directGeminiTts } from './directGemini.ts';
import { idbDeleteWord, idbGetAllWords, idbPutWord, idbPutWords } from './indexedDb.ts';
import {
  remoteDeleteWord,
  remoteEnrichWord,
  remoteExplainWord,
  remoteFlagCommonWord,
  remoteFlagUserWord,
  remoteGetStats,
  remoteListWords,
  remoteLookupCommonWord,
  remoteRegenerateTts,
  remoteSaveWord,
  remoteTts,
  remoteUnflagUserWord,
  remoteUpdateProgress,
} from './remoteApi.ts';

const SETTINGS_KEY = 'wordbook_11plus_settings_v1';
const LOCAL_EVENTS_KEY = 'wordbook_11plus_local_events_v1';

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const deprecatedTextModels = new Set(['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash']);
    const deprecatedTtsModels = new Set(['gemini-2.5-flash-preview-tts', 'gemini-2.5-flash-tts']);
    const geminiModel =
      parsed.geminiModel && !deprecatedTextModels.has(parsed.geminiModel.trim())
        ? parsed.geminiModel.trim()
        : DEFAULT_SETTINGS.geminiModel;
    const geminiTtsModel =
      parsed.geminiTtsModel && !deprecatedTtsModels.has(parsed.geminiTtsModel.trim())
        ? parsed.geminiTtsModel.trim()
        : DEFAULT_SETTINGS.geminiTtsModel;

    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      geminiModel,
      geminiTtsModel,
      speechRate:
        typeof parsed.speechRate === 'number' && parsed.speechRate >= 0.6 && parsed.speechRate <= 1.25
          ? parsed.speechRate
          : DEFAULT_SETTINGS.speechRate,
      defaultSessionSize:
        typeof parsed.defaultSessionSize === 'number' &&
        parsed.defaultSessionSize >= 3 &&
        parsed.defaultSessionSize <= 30
          ? Math.round(parsed.defaultSessionSize)
          : DEFAULT_SETTINGS.defaultSessionSize,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: AppSettings): void {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export function generateWordId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `w_${hex}`;
}

function loadLocalEvents(): PracticeEventRecord[] {
  try {
    const raw = localStorage.getItem(LOCAL_EVENTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PracticeEventRecord[]) : [];
  } catch {
    return [];
  }
}

function appendLocalEvent(ev: PracticeEventRecord): void {
  try {
    const next = [ev, ...loadLocalEvents()].slice(0, 500);
    localStorage.setItem(LOCAL_EVENTS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
}

export function computeLocalStats(words: WordEntry[]): UserStats {
  return computeUserStats(words, loadLocalEvents());
}

export async function listWords(settings: AppSettings): Promise<WordEntry[]> {
  if (settings.backendMode === 'remote-server') {
    return remoteListWords({ serverUrl: settings.serverUrl });
  }
  const rows = await idbGetAllWords();
  return rows.map((w) => ({
    ...w,
    definitions:
      Array.isArray(w.definitions) && w.definitions.length > 0
        ? w.definitions
        : w.definition
          ? [w.definition]
          : [],
  }));
}

export async function fetchUserStats(
  settings: AppSettings,
  localWords: WordEntry[]
): Promise<UserStats> {
  if (settings.backendMode === 'remote-server') {
    return remoteGetStats({ serverUrl: settings.serverUrl });
  }
  return computeLocalStats(localWords);
}

export async function lookupCommonWord(
  settings: AppSettings,
  word: string
): Promise<CommonWordEntry | null> {
  if (settings.backendMode !== 'remote-server') return null;
  try {
    return await remoteLookupCommonWord({ serverUrl: settings.serverUrl }, word);
  } catch {
    return null;
  }
}

export async function flagCommonWord(
  settings: AppSettings,
  commonWordId: string,
  reason: string
): Promise<void> {
  if (settings.backendMode !== 'remote-server') return;
  await remoteFlagCommonWord({ serverUrl: settings.serverUrl }, commonWordId, reason);
}

export async function saveWord(
  settings: AppSettings,
  input: ValidatedWordInput & { commonWordId?: string },
  existing?: WordEntry
): Promise<WordEntry> {
  const checked = validateWordPayload(input);
  if (!checked.ok) {
    throw new Error(checked.error);
  }

  if (settings.backendMode === 'remote-server') {
    const res = await remoteSaveWord(
      { serverUrl: settings.serverUrl },
      { ...checked.value, commonWordId: input.commonWordId },
      existing?.id
    );
    return res.word;
  }

  const now = new Date().toISOString();
  const entry: WordEntry = {
    id: existing?.id ?? checked.value.id ?? generateWordId(),
    word: checked.value.word,
    partOfSpeech: checked.value.partOfSpeech,
    syllables: checked.value.syllables,
    definition: checked.value.definition,
    definitions: checked.value.definitions,
    exampleSentences: checked.value.exampleSentences,
    distractors: checked.value.distractors,
    synonyms: checked.value.synonyms,
    antonyms: checked.value.antonyms,
    spellingTip: checked.value.spellingTip,
    tags: checked.value.tags,
    progress: existing?.progress ?? defaultWordProgress(now),
    flagged: false,
    flaggedAt: undefined,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  await idbPutWord(entry);
  return entry;
}

export async function flagUserWord(
  settings: AppSettings,
  word: WordEntry,
  mode?: PracticeEventMode
): Promise<WordEntry> {
  if (settings.backendMode === 'remote-server') {
    const res = await remoteFlagUserWord({ serverUrl: settings.serverUrl }, word.id, { mode });
    return res.word;
  }
  const now = new Date().toISOString();
  const updated: WordEntry = {
    ...word,
    flagged: true,
    flaggedAt: now,
    updatedAt: now,
  };
  await idbPutWord(updated);
  return updated;
}

export async function unflagUserWord(
  settings: AppSettings,
  word: WordEntry
): Promise<WordEntry> {
  if (settings.backendMode === 'remote-server') {
    const res = await remoteUnflagUserWord({ serverUrl: settings.serverUrl }, word.id);
    return res.word;
  }
  const now = new Date().toISOString();
  const updated: WordEntry = {
    ...word,
    flagged: false,
    flaggedAt: undefined,
    updatedAt: now,
  };
  await idbPutWord(updated);
  return updated;
}

export async function saveWordProgress(
  settings: AppSettings,
  word: WordEntry,
  progress: WordProgressInput,
  event?: {
    mode: PracticeEventMode;
    outcome: 'correct' | 'hinted' | 'incorrect' | ExplainVerdict;
  }
): Promise<WordEntry> {
  if (settings.backendMode === 'remote-server') {
    const res = await remoteUpdateProgress(
      { serverUrl: settings.serverUrl },
      word.id,
      progress,
      event
    );
    return res.word;
  }
  const now = new Date().toISOString();
  if (event) {
    appendLocalEvent({
      id: `ev_${Date.now()}`,
      word: word.word,
      mode: event.mode,
      outcome: event.outcome,
      createdAt: now,
    });
  }
  const updated: WordEntry = {
    ...word,
    progress,
    updatedAt: now,
  };
  await idbPutWord(updated);
  return updated;
}

export async function deleteWord(settings: AppSettings, id: string): Promise<void> {
  if (settings.backendMode === 'remote-server') {
    await remoteDeleteWord({ serverUrl: settings.serverUrl }, id);
    return;
  }
  await idbDeleteWord(id);
}

export async function importWordsBatch(
  settings: AppSettings,
  words: WordEntry[]
): Promise<WordEntry[]> {
  if (settings.backendMode === 'remote-server') {
    const saved: WordEntry[] = [];
    for (const w of words) {
      const checked = validateWordPayload(w);
      if (checked.ok) {
        const res = await remoteSaveWord({ serverUrl: settings.serverUrl }, checked.value);
        saved.push(res.word);
      }
    }
    return saved;
  }
  await idbPutWords(words);
  return idbGetAllWords();
}

export async function enrichWordWithAi(
  settings: AppSettings,
  word: string,
  note = ''
): Promise<ValidatedEnrichment> {
  if (settings.backendMode === 'remote-server') {
    return remoteEnrichWord({ serverUrl: settings.serverUrl }, word, note);
  }
  return directGeminiEnrich(settings.geminiApiKey, settings.geminiModel, word, note);
}

export async function evaluateExplanationWithAi(
  settings: AppSettings,
  params: { word: string; definition: string; audioBase64: string; mimeType: string }
): Promise<ValidatedExplainResult> {
  if (settings.backendMode === 'remote-server') {
    return remoteExplainWord({ serverUrl: settings.serverUrl }, params);
  }
  return directGeminiExplain(settings.geminiApiKey, settings.geminiModel, params);
}

export async function fetchTtsAudio(
  settings: AppSettings,
  params: { text: string; kind: 'word' | 'sentence'; voice: GeminiVoice }
): Promise<Blob> {
  if (settings.backendMode === 'remote-server') {
    return remoteTts({ serverUrl: settings.serverUrl }, params);
  }
  return directGeminiTts(settings.geminiApiKey, settings.geminiTtsModel, params);
}

export async function regenerateRemoteTtsAudio(
  settings: AppSettings,
  params: { text: string; kind: 'word' | 'sentence'; voice: GeminiVoice; commonWordId?: string }
): Promise<{ blob: Blob; audioVersion: number }> {
  if (settings.backendMode !== 'remote-server') {
    const blob = await directGeminiTts(settings.geminiApiKey, settings.geminiTtsModel, params);
    return { blob, audioVersion: 2 };
  }
  return remoteRegenerateTts({ serverUrl: settings.serverUrl }, params);
}

export function isAiAvailable(settings: AppSettings): boolean {
  if (settings.backendMode === 'remote-server') {
    return true;
  }
  return Boolean(settings.geminiApiKey.trim());
}
