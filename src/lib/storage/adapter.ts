import {
  defaultWordProgress,
  validateWordPayload,
  type GeminiVoice,
  type ValidatedEnrichment,
  type ValidatedExplainResult,
  type ValidatedWordInput,
  type WordProgressInput,
} from '../../../shared/validation.ts';
import { DEFAULT_SETTINGS, type AppSettings, type WordEntry } from '../../types/word.ts';
import { directGeminiEnrich, directGeminiExplain, directGeminiTts } from './directGemini.ts';
import { idbDeleteWord, idbGetAllWords, idbPutWord, idbPutWords } from './indexedDb.ts';
import {
  remoteDeleteWord,
  remoteEnrichWord,
  remoteExplainWord,
  remoteListWords,
  remoteSaveWord,
  remoteTts,
  remoteUpdateProgress,
} from './remoteApi.ts';

const SETTINGS_KEY = 'wordbook_11plus_settings_v1';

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

export async function listWords(settings: AppSettings): Promise<WordEntry[]> {
  if (settings.backendMode === 'remote-server') {
    return remoteListWords({
      serverUrl: settings.serverUrl,
      passcode: settings.serverPasscode,
    });
  }
  return idbGetAllWords();
}

export async function saveWord(
  settings: AppSettings,
  input: ValidatedWordInput,
  existing?: WordEntry
): Promise<WordEntry> {
  const checked = validateWordPayload(input);
  if (!checked.ok) {
    throw new Error(checked.error);
  }

  if (settings.backendMode === 'remote-server') {
    return remoteSaveWord(
      { serverUrl: settings.serverUrl, passcode: settings.serverPasscode },
      checked.value,
      existing?.id
    );
  }

  const now = new Date().toISOString();
  const entry: WordEntry = {
    id: existing?.id ?? checked.value.id ?? generateWordId(),
    word: checked.value.word,
    partOfSpeech: checked.value.partOfSpeech,
    syllables: checked.value.syllables,
    definition: checked.value.definition,
    exampleSentences: checked.value.exampleSentences,
    distractors: checked.value.distractors,
    synonyms: checked.value.synonyms,
    antonyms: checked.value.antonyms,
    spellingTip: checked.value.spellingTip,
    tags: checked.value.tags,
    progress: existing?.progress ?? defaultWordProgress(now),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  await idbPutWord(entry);
  return entry;
}

export async function saveWordProgress(
  settings: AppSettings,
  word: WordEntry,
  progress: WordProgressInput
): Promise<WordEntry> {
  if (settings.backendMode === 'remote-server') {
    return remoteUpdateProgress(
      { serverUrl: settings.serverUrl, passcode: settings.serverPasscode },
      word.id,
      progress
    );
  }
  const updated: WordEntry = {
    ...word,
    progress,
    updatedAt: new Date().toISOString(),
  };
  await idbPutWord(updated);
  return updated;
}

export async function deleteWord(settings: AppSettings, id: string): Promise<void> {
  if (settings.backendMode === 'remote-server') {
    await remoteDeleteWord(
      { serverUrl: settings.serverUrl, passcode: settings.serverPasscode },
      id
    );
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
        const entry = await remoteSaveWord(
          { serverUrl: settings.serverUrl, passcode: settings.serverPasscode },
          checked.value
        );
        saved.push(entry);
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
    return remoteEnrichWord(
      { serverUrl: settings.serverUrl, passcode: settings.serverPasscode },
      word,
      note
    );
  }
  return directGeminiEnrich(settings.geminiApiKey, settings.geminiModel, word, note);
}

export async function evaluateExplanationWithAi(
  settings: AppSettings,
  params: { word: string; definition: string; audioBase64: string; mimeType: string }
): Promise<ValidatedExplainResult> {
  if (settings.backendMode === 'remote-server') {
    return remoteExplainWord(
      { serverUrl: settings.serverUrl, passcode: settings.serverPasscode },
      params
    );
  }
  return directGeminiExplain(settings.geminiApiKey, settings.geminiModel, params);
}

export async function fetchTtsAudio(
  settings: AppSettings,
  params: { text: string; kind: 'word' | 'sentence'; voice: GeminiVoice }
): Promise<Blob> {
  if (settings.backendMode === 'remote-server') {
    return remoteTts(
      { serverUrl: settings.serverUrl, passcode: settings.serverPasscode },
      params
    );
  }
  return directGeminiTts(settings.geminiApiKey, settings.geminiTtsModel, params);
}

export function isAiAvailable(settings: AppSettings): boolean {
  if (settings.backendMode === 'remote-server') {
    return true;
  }
  return Boolean(settings.geminiApiKey.trim());
}
