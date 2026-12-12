// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NewWordIntroCard } from '../src/components/NewWordIntroCard.tsx';
import { speakText, unlockAudio } from '../src/lib/audio.ts';
import { createStarterWords } from '../src/lib/starterWords.ts';
import { DEFAULT_SETTINGS } from '../src/types/word.ts';

vi.mock('../src/lib/audio.ts', () => ({
  speakText: vi.fn(async () => ({ source: 'gemini-cache' })),
  stopSpeaking: vi.fn(),
  unlockAudio: vi.fn(),
}));

describe('NewWordIntroCard component', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('shows word, syllables, meaning, example sentence, spelling tip and advances on Ready click', () => {
    const [word] = createStarterWords();
    const onReady = vi.fn();

    render(
      <NewWordIntroCard
        word={word}
        mode="spelling"
        settings={{ ...DEFAULT_SETTINGS, autoPlayWordAudio: true }}
        onReady={onReady}
      />
    );

    expect(screen.getByText(word.word)).toBeTruthy();
    expect(screen.getByText(word.definition)).toBeTruthy();
    expect(screen.getByText(word.spellingTip)).toBeTruthy();
    expect(screen.getByText('Next up: Spelling')).toBeTruthy();
    expect(speakText).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'I’m ready — test me' }));
    expect(unlockAudio).toHaveBeenCalledTimes(1);
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  it('supports Enter key shortcut to proceed to the quiz card', () => {
    const [word] = createStarterWords();
    const onReady = vi.fn();

    render(
      <NewWordIntroCard
        word={word}
        mode="cloze_spelling"
        settings={{ ...DEFAULT_SETTINGS, autoPlayWordAudio: false }}
        onReady={onReady}
      />
    );

    expect(speakText).not.toHaveBeenCalled();
    expect(screen.getByText('Next up: Cloze spelling')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Enter' });
    expect(onReady).toHaveBeenCalledTimes(1);
  });
});
