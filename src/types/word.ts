import type { SessionRole } from '../../shared/auth.ts';
import type { PracticeEventMode } from '../../shared/spacedRepetition.ts';
import { DEFAULT_DAILY_GOAL, type DailyStudyPoint } from '../../shared/stats.ts';
import type {
  ExplainVerdict,
  GeminiVoice,
  PartOfSpeech,
  WordProgressInput,
} from '../../shared/validation.ts';

export type PracticeMode = PracticeEventMode | 'mixed';
export type BackendMode = 'local-browser' | 'remote-server';
export type ThemeName = 'paper' | 'crisp' | 'evening';
export type KeyboardLayout = 'qwerty' | 'abc';
export type TtsProvider = 'gemini-with-fallback' | 'browser-only';

export interface AuthUser {
  id: string;
  username: string;
  role: SessionRole;
  readOnly: boolean;
  adminUsername?: string;
}

export interface StoredSession {
  token: string;
  user: AuthUser;
  adminBackup?: {
    token: string;
    user: AuthUser;
  };
}

export interface WordEntry {
  id: string;
  commonWordId?: string;
  word: string;
  partOfSpeech: PartOfSpeech;
  syllables: string;
  definition: string;
  definitions: string[];
  exampleSentences: string[];
  distractors: string[];
  synonyms: string[];
  antonyms: string[];
  spellingTip: string;
  tags: string[];
  progress: WordProgressInput;
  flagged?: boolean;
  flaggedAt?: string;
  audioVersion?: number;
  createdAt: string;
  updatedAt: string;
}

export interface CommonWordEntry {
  id: string;
  word: string;
  partOfSpeech: PartOfSpeech;
  syllables: string;
  definition: string;
  definitions: string[];
  exampleSentences: string[];
  distractors: string[];
  synonyms: string[];
  antonyms: string[];
  spellingTip: string;
  tags: string[];
  curatedByAdmin: boolean;
  createdBy: string;
  flagged: boolean;
  flagReason: string;
  flaggedBy: string;
  flaggedAt?: string;
  audioVersion?: number;
  createdAt: string;
  updatedAt: string;
}

export interface PracticeEventRecord {
  id: string;
  word: string;
  mode: PracticeEventMode;
  outcome: 'correct' | 'hinted' | 'incorrect' | ExplainVerdict;
  createdAt: string;
}

export interface UserStats {
  totalWords: number;
  mastery: {
    spelling: { new: number; learning: number; familiar: number; mastered: number };
    meaning: { new: number; learning: number; familiar: number; mastered: number };
  };
  attempts7d: number;
  attempts30d: number;
  dailyActivity?: DailyStudyPoint[];
  byMode: {
    spelling: { attempts: number; confident: number; hinted: number; missed: number };
    meaning: { attempts: number; confident: number; hinted: number; missed: number };
    explain: { attempts: number; spotOn: number; almost: number; notQuite: number };
  };
  trickyWords: Array<{
    id: string;
    word: string;
    spellingAttempts: number;
    spellingCorrect: number;
    meaningAttempts: number;
    meaningCorrect: number;
  }>;
  recentEvents: PracticeEventRecord[];
}

export interface CommonTagSummary {
  tag: string;
  totalCount: number;
  alreadyInUserList: number;
}

export interface AdminUserSummary {
  id: string;
  username: string;
  wordCount: number;
  spellingMastered: number;
  meaningMastered: number;
  attempts7d: number;
  createdAt: string;
  lastLoginAt?: string;
}

export interface AppSettings {
  theme: ThemeName;
  backendMode: BackendMode;
  /** Used when backendMode === 'remote-server' (Cloudflare Worker URL) */
  serverUrl: string;
  /** Legacy field retained for compatibility; user auth uses signed session tokens */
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
  introduceNewWordsFirst: boolean;
  keyboardLayout: KeyboardLayout;
  defaultSessionSize: number;
  dailyGoal: number;
}

export interface SessionCard {
  word: WordEntry;
  mode: PracticeEventMode;
}

export interface SessionResultItem {
  wordId: string;
  word: string;
  mode: PracticeEventMode;
  outcome: 'correct' | 'hinted' | 'incorrect' | ExplainVerdict;
  detail?: string;
}

const DEFAULT_SERVER_URL =
  typeof import.meta !== 'undefined' && typeof import.meta.env?.VITE_DEFAULT_SERVER_URL === 'string'
    ? import.meta.env.VITE_DEFAULT_SERVER_URL.trim()
    : '';

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'paper',
  backendMode: DEFAULT_SERVER_URL ? 'remote-server' : 'local-browser',
  serverUrl: DEFAULT_SERVER_URL,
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
  introduceNewWordsFirst: true,
  keyboardLayout: 'qwerty',
  defaultSessionSize: 8,
  dailyGoal: DEFAULT_DAILY_GOAL,
};
