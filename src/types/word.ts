import type {
  ExplainVerdict,
  GeminiVoice,
  PartOfSpeech,
  WordProgressInput,
} from '../../shared/validation.ts';

export type PracticeMode = 'spelling' | 'meaning' | 'explain' | 'mixed';
export type BackendMode = 'local-browser' | 'remote-server';
export type ThemeName = 'paper' | 'crisp' | 'evening';
export type KeyboardLayout = 'qwerty' | 'abc';
export type TtsProvider = 'gemini-with-fallback' | 'browser-only';

export interface WordEntry {
  id: string;
  word: string;
  partOfSpeech: PartOfSpeech;
  syllables: string;
  definition: string;
  exampleSentences: string[];
  distractors: string[];
  synonyms: string[];
  antonyms: string[];
  spellingTip: string;
  tags: string[];
  progress: WordProgressInput;
  createdAt: string;
  updatedAt: string;
}

export interface AppSettings {
  theme: ThemeName;
  backendMode: BackendMode;
  /** Used when backendMode === 'remote-server' (Local Node server or Cloudflare Worker URL) */
  serverUrl: string;
  /** Shared family passcode for remote server / Cloudflare Worker */
  serverPasscode: string;
  /** Used only when backendMode === 'local-browser' (BYOK on GitHub Pages) */
  geminiApiKey: string;
  geminiModel: string;
  geminiTtsModel: string;
  geminiVoice: GeminiVoice;
  ttsProvider: TtsProvider;
  speechRate: number;
  autoPlayWordAudio: boolean;
  showWordLengthSlots: boolean;
  requireRetypeOnMistake: boolean;
  showSynonymsOnReveal: boolean;
  keyboardLayout: KeyboardLayout;
  defaultSessionSize: number;
}

export interface SessionCard {
  word: WordEntry;
  mode: 'spelling' | 'meaning' | 'explain';
}

export interface SessionResultItem {
  wordId: string;
  word: string;
  mode: 'spelling' | 'meaning' | 'explain';
  outcome: 'correct' | 'hinted' | 'incorrect' | ExplainVerdict;
  detail?: string;
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'paper',
  backendMode: 'local-browser',
  serverUrl: '',
  serverPasscode: '',
  geminiApiKey: '',
  geminiModel: 'gemini-3.5-flash-lite',
  geminiTtsModel: 'gemini-3.8-flash-lite-tts',
  geminiVoice: 'Kore',
  ttsProvider: 'gemini-with-fallback',
  speechRate: 0.95,
  autoPlayWordAudio: true,
  showWordLengthSlots: false,
  requireRetypeOnMistake: true,
  showSynonymsOnReveal: true,
  keyboardLayout: 'qwerty',
  defaultSessionSize: 8,
};
