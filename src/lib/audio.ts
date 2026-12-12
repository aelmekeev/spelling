import type { AppSettings } from '../types/word.ts';
import { fetchTtsAudio, isAiAvailable, regenerateRemoteTtsAudio } from './storage/adapter.ts';
import { idbDeleteAudio, idbGetAudio, idbPutAudio } from './storage/indexedDb.ts';

let sharedAudioCtx: AudioContext | null = null;
let activeSourceNode: AudioBufferSourceNode | null = null;
let activeAudioEl: HTMLAudioElement | null = null;
let activeObjectUrl: string | null = null;
let activeResolve: (() => void) | null = null;
let activeTimeoutId: number | null = null;
let playbackGen = 0;
const inflightAudioFetches = new Map<string, Promise<Blob>>();

export interface SpeakResult {
  source: 'gemini-cache' | 'gemini-live' | 'browser' | 'blocked';
  notice?: string;
}

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new Ctor();
  }
  return sharedAudioCtx;
}

/**
 * Must be called synchronously inside a user tap/click handler on iPadOS Safari.
 * Unlocks a single shared AudioContext so audio fetched asynchronously via Gemini TTS
 * still plays cleanly after `await fetch(...)` completes.
 */
export function unlockAudio(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }
    // Play a 1-sample silent buffer to satisfy iPadOS Safari's hardware unlock
    const buffer = ctx.createBuffer(1, 1, 22050);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    src.start(0);
  } catch {
    // Best-effort unlock
  }
}

function clearActiveTimer(): void {
  if (activeTimeoutId !== null) {
    window.clearTimeout(activeTimeoutId);
    activeTimeoutId = null;
  }
}

export function stopSpeaking(): void {
  playbackGen += 1;
  clearActiveTimer();

  if (activeSourceNode) {
    try {
      activeSourceNode.onended = null;
      activeSourceNode.stop();
      activeSourceNode.disconnect();
    } catch {
      // ignore already-stopped node
    }
    activeSourceNode = null;
  }

  if (activeAudioEl) {
    try {
      activeAudioEl.onended = null;
      activeAudioEl.onerror = null;
      activeAudioEl.pause();
      activeAudioEl.currentTime = 0;
    } catch {
      // ignore
    }
    activeAudioEl = null;
  }

  if (activeObjectUrl) {
    URL.revokeObjectURL(activeObjectUrl);
    activeObjectUrl = null;
  }

  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }

  if (activeResolve) {
    const resolve = activeResolve;
    activeResolve = null;
    resolve();
  }
}

/**
 * Voice- and model-agnostic IndexedDB cache key so future Gemini voice/model changes
 * never invalidate previously downloaded audio clips on student devices.
 */
export function makeTtsCacheKey(
  text: string,
  kind: 'word' | 'sentence',
  audioVersion = 1
): string {
  const base = `v3:${kind}:${text.trim().toLowerCase()}`;
  return audioVersion > 1 ? `${base}:r${audioVersion}` : base;
}

function makeLegacyV2CacheKey(
  text: string,
  kind: 'word' | 'sentence',
  voice: string,
  model: string
): string {
  return `v2:${model}:${kind}:${voice}:${text.trim().toLowerCase()}`;
}

async function playWithWebAudio(
  blob: Blob,
  playbackRate: number,
  gen: number
): Promise<void> {
  const ctx = getAudioContext();
  if (!ctx) throw new Error('Web Audio API unavailable.');

  if (ctx.state === 'suspended') {
    await ctx.resume();
  }
  if (ctx.state !== 'running') {
    const err = new Error('Autoplay blocked until tapped.');
    err.name = 'NotAllowedError';
    throw err;
  }

  const arrayBuf = await blob.arrayBuffer();
  if (gen !== playbackGen) return;

  // Slice copy because Safari detaches the passed ArrayBuffer during decodeAudioData
  const audioBuffer = await ctx.decodeAudioData(arrayBuf.slice(0));
  if (gen !== playbackGen) return;

  return new Promise<void>((resolve) => {
    const src = ctx.createBufferSource();
    src.buffer = audioBuffer;
    const clampedRate = Math.max(0.6, Math.min(1.25, playbackRate));
    src.playbackRate.value = clampedRate;
    src.connect(ctx.destination);

    activeSourceNode = src;
    activeResolve = resolve;

    const finish = () => {
      clearActiveTimer();
      if (activeSourceNode === src) activeSourceNode = null;
      if (activeResolve === resolve) activeResolve = null;
      try {
        src.disconnect();
      } catch {
        // ignore
      }
      resolve();
    };

    src.onended = finish;
    const expectedMs = Math.ceil((audioBuffer.duration / clampedRate) * 1000) + 2500;
    activeTimeoutId = window.setTimeout(finish, Math.max(4000, expectedMs));

    src.start(0);
  });
}

function playWithHtmlAudio(
  blob: Blob,
  playbackRate: number,
  gen: number
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (gen !== playbackGen) {
      resolve();
      return;
    }
    const url = URL.createObjectURL(blob);
    activeObjectUrl = url;
    const audio = new Audio(url);
    audio.setAttribute('playsinline', 'true');
    audio.playbackRate = Math.max(0.6, Math.min(1.25, playbackRate));
    activeAudioEl = audio;
    activeResolve = resolve;

    const cleanup = () => {
      clearActiveTimer();
      if (activeObjectUrl === url) {
        URL.revokeObjectURL(url);
        activeObjectUrl = null;
      }
      if (activeAudioEl === audio) activeAudioEl = null;
      if (activeResolve === resolve) activeResolve = null;
    };

    audio.onended = () => {
      cleanup();
      resolve();
    };
    audio.onerror = () => {
      cleanup();
      reject(new Error('Audio playback failed.'));
    };

    // Guard against iPadOS Safari stalling silently on blob URLs
    activeTimeoutId = window.setTimeout(() => {
      cleanup();
      reject(new Error('Audio playback timed out.'));
    }, 15000);

    const playPromise = audio.play();
    if (playPromise) {
      playPromise.catch((err) => {
        cleanup();
        reject(err);
      });
    }
  });
}

async function playBlob(blob: Blob, playbackRate: number, gen: number): Promise<void> {
  if (blob.size < 44) {
    throw new Error('Received empty audio clip.');
  }
  try {
    await playWithWebAudio(blob, playbackRate, gen);
  } catch (err) {
    if (err instanceof Error && err.name === 'NotAllowedError') {
      throw err;
    }
    await playWithHtmlAudio(blob, playbackRate, gen);
  }
}

function pickBritishVoice(): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;

  const preferredNames = ['serena', 'martha', 'daniel', 'kate', 'stephanie', 'google uk english'];
  const gbVoices = voices.filter((v) => v.lang.toLowerCase().startsWith('en-gb'));

  for (const pref of preferredNames) {
    const found = gbVoices.find((v) => v.name.toLowerCase().includes(pref));
    if (found) return found;
  }
  if (gbVoices.length > 0) return gbVoices[0];

  const enVoices = voices.filter((v) => v.lang.toLowerCase().startsWith('en'));
  return enVoices[0] ?? null;
}

export function speakWithBrowserTts(text: string, rate = 0.95, gen?: number): Promise<void> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      reject(new Error('Speech synthesis is not supported in this browser.'));
      return;
    }
    if (gen !== undefined && gen !== playbackGen) {
      resolve();
      return;
    }

    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'en-GB';
    const clampedRate = Math.max(0.6, Math.min(1.25, rate));
    utterance.rate = clampedRate;
    const voice = pickBritishVoice();
    if (voice) utterance.voice = voice;

    activeResolve = resolve;
    const finish = () => {
      clearActiveTimer();
      if (activeResolve === resolve) activeResolve = null;
      resolve();
    };

    utterance.onend = finish;
    utterance.onerror = finish;

    // Safety timeout: iPadOS Safari occasionally drops speechSynthesis events without firing onend/onerror
    const estimatedMs = Math.max(3500, Math.ceil((text.length * 95) / clampedRate) + 4000);
    activeTimeoutId = window.setTimeout(finish, estimatedMs);

    window.speechSynthesis.speak(utterance);
  });
}

function summarizeTtsFailure(err: unknown): string {
  const raw = err instanceof Error ? err.message : '';
  const lower = raw.toLowerCase();
  if (lower.includes('timed out') || lower.includes('timeout')) {
    return 'Using device voice (cloud audio timed out).';
  }
  if (lower.includes('limit') || lower.includes('429')) {
    return 'Using device voice (cloud audio limit reached).';
  }
  if (lower.includes('402') || lower.includes('payment')) {
    return 'Using device voice (Gemini credits unavailable).';
  }
  if (lower.includes('offline') || lower.includes('network') || lower.includes('fetch')) {
    return 'Using device voice (network unavailable).';
  }
  return 'Using device voice (cloud audio could not load).';
}

async function getCachedAudioBlob(
  cleanText: string,
  kind: 'word' | 'sentence',
  settings: AppSettings,
  audioVersion = 1
): Promise<Blob | null> {
  const cacheKey = makeTtsCacheKey(cleanText, kind, audioVersion);
  let cached = await idbGetAudio(cacheKey);
  if (!cached && audioVersion <= 1) {
    // Seamless read-through migration from older v2 local clips
    const legacyKey = makeLegacyV2CacheKey(
      cleanText,
      kind,
      settings.geminiVoice,
      settings.geminiTtsModel
    );
    cached = await idbGetAudio(legacyKey);
    if (cached && cached.size >= 44) {
      await idbPutAudio(cacheKey, cached);
    }
  }
  return cached && cached.size >= 44 ? cached : null;
}

function fetchAndCacheAudioDeduplicated(
  cleanText: string,
  kind: 'word' | 'sentence',
  settings: AppSettings,
  audioVersion = 1
): Promise<Blob> {
  const cacheKey = makeTtsCacheKey(cleanText, kind, audioVersion);
  const existing = inflightAudioFetches.get(cacheKey);
  if (existing) return existing;

  const task = (async () => {
    const blob = await fetchTtsAudio(settings, {
      text: cleanText,
      kind,
      voice: settings.geminiVoice,
    });
    if (blob.size < 44) {
      throw new Error('Empty audio response from server.');
    }
    await idbPutAudio(cacheKey, blob);
    return blob;
  })().finally(() => {
    if (inflightAudioFetches.get(cacheKey) === task) {
      inflightAudioFetches.delete(cacheKey);
    }
  });

  inflightAudioFetches.set(cacheKey, task);
  return task;
}

export interface PrewarmWordTarget {
  word: string;
  audioVersion?: number;
}

export interface PrewarmProgress {
  completed: number;
  total: number;
  downloaded: number;
  alreadyCached: number;
  failed: number;
  stoppedReason?: string;
}

/**
 * Silently pre-warms word-only TTS audio into IndexedDB (never fetches sentences).
 * Skips words already cached locally, shares in-flight requests with `speakText`,
 * and stops early on cancellation or rate-limit/auth errors.
 */
export async function prewarmWordListAudio(
  targets: PrewarmWordTarget[],
  settings: AppSettings,
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: PrewarmProgress) => void;
  } = {}
): Promise<PrewarmProgress> {
  const progress: PrewarmProgress = {
    completed: 0,
    total: 0,
    downloaded: 0,
    alreadyCached: 0,
    failed: 0,
  };

  const useGemini = settings.ttsProvider === 'gemini-with-fallback' && isAiAvailable(settings);
  if (!useGemini) return progress;

  // Deduplicate targets by cache key so repeated words in a session only check once
  const uniqueTargets: Array<{ text: string; audioVersion: number }> = [];
  const seenKeys = new Set<string>();
  for (const t of targets) {
    const clean = t.word.trim();
    if (!clean) continue;
    const version = t.audioVersion ?? 1;
    const key = makeTtsCacheKey(clean, 'word', version);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    uniqueTargets.push({ text: clean, audioVersion: version });
  }

  progress.total = uniqueTargets.length;
  if (uniqueTargets.length === 0) return progress;

  for (const target of uniqueTargets) {
    if (options.signal?.aborted) {
      progress.stoppedReason = 'cancelled';
      break;
    }

    const cached = await getCachedAudioBlob(target.text, 'word', settings, target.audioVersion);
    if (cached) {
      progress.alreadyCached += 1;
      progress.completed += 1;
      options.onProgress?.({ ...progress });
      continue;
    }

    if (options.signal?.aborted) {
      progress.stoppedReason = 'cancelled';
      break;
    }

    try {
      await fetchAndCacheAudioDeduplicated(target.text, 'word', settings, target.audioVersion);
      progress.downloaded += 1;
      progress.completed += 1;
      options.onProgress?.({ ...progress });
    } catch (err) {
      progress.failed += 1;
      const msg = err instanceof Error ? err.message : '';
      const lower = msg.toLowerCase();
      // Stop immediately on rate limit, quota/billing, or auth failures instead of hammering the Worker
      if (
        lower.includes('limit') ||
        lower.includes('429') ||
        lower.includes('402') ||
        lower.includes('401') ||
        lower.includes('403') ||
        lower.includes('disabled')
      ) {
        progress.stoppedReason = msg || 'Audio limit reached.';
        options.onProgress?.({ ...progress });
        break;
      }
      progress.completed += 1;
      options.onProgress?.({ ...progress });
    }
  }

  return progress;
}

/**
 * Speaks a word or sentence aloud in British English:
 * 1. Synchronously unlocks shared AudioContext on tap so iPadOS Safari plays reliably after async fetch.
 * 2. Checks IndexedDB cache first; shares any in-flight pre-warm fetch or fetches & caches WAV via Gemini TTS.
 * 3. Falls back cleanly to `en-GB` Web Speech API with a non-blocking notice on failure,
 *    and never leaves the UI stuck in a loading/speaking state.
 */
export async function speakText(options: {
  text: string;
  kind: 'word' | 'sentence';
  settings: AppSettings;
  slow?: boolean;
  isAutoPlay?: boolean;
  audioVersion?: number;
}): Promise<SpeakResult> {
  const { text, kind, settings, slow = false, isAutoPlay = false, audioVersion = 1 } = options;
  const cleanText = text.trim();
  if (!cleanText) return { source: 'browser' };

  if (!isAutoPlay) {
    unlockAudio();
  }

  stopSpeaking();
  const gen = playbackGen;

  const rate = slow ? Math.max(0.68, settings.speechRate * 0.76) : settings.speechRate;
  const useGemini = settings.ttsProvider === 'gemini-with-fallback' && isAiAvailable(settings);
  let fallbackNotice: string | undefined;

  if (useGemini) {
    const cached = await getCachedAudioBlob(cleanText, kind, settings, audioVersion);
    if (gen !== playbackGen) return { source: 'gemini-cache' };

    if (cached) {
      try {
        await playBlob(cached, rate, gen);
        return { source: 'gemini-cache' };
      } catch (err) {
        if (err instanceof Error && err.name === 'NotAllowedError') {
          return { source: 'blocked', notice: 'Tap “Say word” to play audio on this device.' };
        }
        fallbackNotice = 'Using device voice (cached audio could not play).';
      }
    } else {
      try {
        const blob = await fetchAndCacheAudioDeduplicated(cleanText, kind, settings, audioVersion);
        if (gen !== playbackGen) return { source: 'gemini-live' };
        await playBlob(blob, rate, gen);
        return { source: 'gemini-live' };
      } catch (err) {
        if (err instanceof Error && err.name === 'NotAllowedError') {
          return { source: 'blocked', notice: 'Audio ready — tap “Say word” to play.' };
        }
        fallbackNotice = summarizeTtsFailure(err);
      }
    }
  }

  if (gen !== playbackGen) return { source: 'browser' };

  // Avoid silent hung speechSynthesis during blocked auto-play on iPadOS
  if (isAutoPlay) {
    const ctx = getAudioContext();
    if (ctx && ctx.state === 'suspended') {
      return { source: 'blocked', notice: 'Tap “Say word” to hear the word.' };
    }
  }

  try {
    await speakWithBrowserTts(cleanText, rate, gen);
    return { source: 'browser', notice: fallbackNotice };
  } catch {
    return {
      source: 'blocked',
      notice: fallbackNotice || 'Could not play audio on this device. Tap “Say word” to retry.',
    };
  }
}

/**
 * Admin action: purges remote R2 cache (across all voices), generates a fresh Gemini TTS clip,
 * increments `common_words.audio_version` so student devices automatically refresh local IndexedDB,
 * updates Admin's local IndexedDB cache, and immediately plays the new clip for verification.
 */
export async function regenerateTtsAudio(options: {
  text: string;
  kind: 'word' | 'sentence';
  settings: AppSettings;
  commonWordId?: string;
  currentAudioVersion?: number;
}): Promise<{ audioVersion: number }> {
  const { text, kind, settings, commonWordId, currentAudioVersion = 1 } = options;
  const cleanText = text.trim();
  if (!cleanText) throw new Error('Text to regenerate is empty.');

  unlockAudio();
  stopSpeaking();
  const gen = playbackGen;

  const { blob, audioVersion } = await regenerateRemoteTtsAudio(settings, {
    text: cleanText,
    kind,
    voice: settings.geminiVoice,
    commonWordId,
  });

  if (blob.size < 44) {
    throw new Error('Received empty audio clip from server.');
  }

  // Purge stale local IndexedDB entries on Admin's device and store fresh clip under new version key
  const oldKey = makeTtsCacheKey(cleanText, kind, currentAudioVersion);
  const baseKey = makeTtsCacheKey(cleanText, kind, 1);
  const legacyV2Key = makeLegacyV2CacheKey(
    cleanText,
    kind,
    settings.geminiVoice,
    settings.geminiTtsModel
  );
  const nextKey = makeTtsCacheKey(cleanText, kind, audioVersion);
  await Promise.all([
    idbDeleteAudio(oldKey),
    idbDeleteAudio(baseKey),
    idbDeleteAudio(legacyV2Key),
  ]);
  await idbPutAudio(nextKey, blob);

  if (gen === playbackGen) {
    try {
      await playBlob(blob, settings.speechRate, gen);
    } catch {
      // Playback failure should not hide that regeneration succeeded
    }
  }

  return { audioVersion };
}
