import type { AiLimitsConfig } from '../../shared/aiLimits.ts';
import type { SessionPayload } from '../../shared/auth.ts';

export interface Env {
  DB: D1Database;
  AUDIO_CACHE?: R2Bucket;
  GEMINI_API_KEY?: string;
  ADMIN_USERNAME?: string;
  ADMIN_PIN?: string;
  SESSION_SECRET?: string;
  FAMILY_INVITE_CODE?: string;
  ALLOWED_ORIGINS?: string;
  GEMINI_MODEL?: string;
  GEMINI_TTS_MODEL?: string;
  GEMINI_TTS_VOICE?: string;
  AI_DISABLED?: string;
  MAX_NEW_USERS_PER_DAY?: string;
  AI_RATE_LIMIT_PER_10M?: string;
  AI_MAX_DAILY_REQUESTS?: string;
  AI_MAX_MONTHLY_REQUESTS?: string;
  AI_MAX_MONTHLY_COST_USD?: string;
}

export interface RequestContext {
  request: Request;
  env: Env;
  url: URL;
  pathname: string;
  origin: string | null;
  allowedOrigins: Set<string>;
  limits: AiLimitsConfig;
  sessionSecret: string;
  adminUsername: string;
  adminPin: string;
  inviteCode: string;
}

export interface AuthedRequestContext extends RequestContext {
  session: SessionPayload;
}

export interface UserWordRow {
  id: string;
  user_id: string;
  common_word_id: string | null;
  word: string;
  part_of_speech: string;
  syllables: string;
  definition: string;
  definitions_json?: string;
  example_sentences_json: string;
  distractors_json: string;
  synonyms_json: string;
  antonyms_json: string;
  spelling_tip: string;
  tags_json: string;
  progress_json: string;
  flagged?: number;
  flagged_at?: string | null;
  audio_version?: number;
  created_at: string;
  updated_at: string;
}

export interface CommonWordRow {
  id: string;
  word: string;
  word_lower: string;
  part_of_speech: string;
  syllables: string;
  definition: string;
  definitions_json?: string;
  example_sentences_json: string;
  distractors_json: string;
  synonyms_json: string;
  antonyms_json: string;
  spelling_tip: string;
  tags_json?: string;
  curated_by_admin: number;
  created_by: string;
  flagged: number;
  flag_reason: string;
  flagged_by: string;
  flagged_at: string | null;
  audio_version?: number;
  created_at: string;
  updated_at: string;
}

export interface PracticeEventRow {
  id: string;
  user_id: string;
  user_word_id: string;
  word: string;
  mode: string;
  outcome: string;
  created_at: string;
}

export interface UsageRow {
  total_requests: number;
  enrich_requests: number;
  tts_requests: number;
  explain_requests: number;
  input_tokens: number;
  output_tokens: number;
  estimated_cost_usd: number;
}
