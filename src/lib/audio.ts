import type { AppSettings } from '../types/word.ts';
import { fetchTtsAudio, isAiAvailable } from './storage/adapter.ts';
import { idbGetAudio, idbPutAudio } from './storage/indexedDb.ts';

let activeAudio: HTMLAudioElement | null = null;
let activeObjectUrl: string | null = null;

export function stopSpeaking(): void {
  if (activeAudio) {
    activeAudio.pause();
    activeAudio.currentTime = 0;
    activeAudio = null;
  }
  if (activeObjectUrl) {
    URL.revokeObjectURL(activeObjectUrl);
    activeObjectUrl = null;
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
}

function makeCacheKey(
  text: string,
  kind: 'word' | 'sentence',
  voice: string,
  model: string
): string {
  return `v2:${model}:${kind}:${voice}:${text.trim().toLowerCase()}`;
}

function playBlob(blob: Blob, playbackRate: number): Promise<void> {
  return new Promise((resolve, reject) => {
    stopSpeaking();
    const url = URL.createObjectURL(blob);
    activeObjectUrl = url;
    const audio = new Audio(url);
    audio.playbackRate = Math.max(0.6, Math.min(1.25, playbackRate));
    activeAudio = audio;

    audio.onended = () => {
      if (activeObjectUrl === url) {
        URL.revokeObjectURL(url);
        activeObjectUrl = null;
      }
      if (activeAudio === audio) {
        activeAudio = null;
      }
      resolve();
    };
    audio.onerror = () => {
      if (activeObjectUrl === url) {
        URL.revokeObjectURL(url);
        activeObjectUrl = null;
      }
      if (activeAudio === audio) {
        activeAudio = null;
      }
      reject(new Error('Audio playback failed.'));
    };

    const playPromise = audio.play();
    if (playPromise) {
      playPromise.catch((err) => reject(err));
    }
  });
}

function pickBritishVoice(): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;

  // Prefer high-quality British English voices common on iPadOS / macOS / Chrome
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

export function speakWithBrowserTts(text: string, rate = 0.95): Promise<void> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      reject(new Error('Speech synthesis is not supported in this browser.'));
      return;
    }
    stopSpeaking();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'en-GB';
    utterance.rate = Math.max(0.6, Math.min(1.25, rate));
    const voice = pickBritishVoice();
    if (voice) utterance.voice = voice;

    utterance.onend = () => resolve();
    utterance.onerror = () => resolve(); // Avoid noisy errors when cancelled mid-word
    window.speechSynthesis.speak(utterance);
  });
}

/**
 * Speaks a word or sentence aloud in British English:
 * 1. If Gemini TTS is enabled & available, checks IndexedDB cache first.
 * 2. Generates + caches WAV via Gemini TTS on first play.
 * 3. Transparently falls back to `en-GB` Web Speech API if offline or unconfigured.
 */
export async function speakText(options: {
  text: string;
  kind: 'word' | 'sentence';
  settings: AppSettings;
  slow?: boolean;
}): Promise<{ source: 'gemini-cache' | 'gemini-live' | 'browser' }> {
  const { text, kind, settings, slow = false } = options;
  const cleanText = text.trim();
  if (!cleanText) return { source: 'browser' };

  const rate = slow ? Math.max(0.68, settings.speechRate * 0.76) : settings.speechRate;
  const useGemini = settings.ttsProvider === 'gemini-with-fallback' && isAiAvailable(settings);

  if (useGemini) {
    const cacheKey = makeCacheKey(cleanText, kind, settings.geminiVoice, settings.geminiTtsModel);
    const cached = await idbGetAudio(cacheKey);
    if (cached) {
      try {
        await playBlob(cached, rate);
        return { source: 'gemini-cache' };
      } catch {
        // Fall through to browser TTS
      }
    } else {
      try {
        const blob = await fetchTtsAudio(settings, {
          text: cleanText,
          kind,
          voice: settings.geminiVoice,
        });
        await idbPutAudio(cacheKey, blob);
        await playBlob(blob, rate);
        return { source: 'gemini-live' };
      } catch {
        // Gracefully degrade to browser British English voice
      }
    }
  }

  await speakWithBrowserTts(cleanText, rate);
  return { source: 'browser' };
}
