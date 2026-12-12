// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClozeSpellingPractice } from '../src/components/ClozeSpellingPractice.tsx';
import { speakText } from '../src/lib/audio.ts';
import { createStarterWords } from '../src/lib/starterWords.ts';
import { DEFAULT_SETTINGS } from '../src/types/word.ts';

vi.mock('../src/lib/audio.ts', () => ({
  speakText: vi.fn(async () => ({ usedFallback: false })),
  stopSpeaking: vi.fn(),
}));

function tapLetters(text: string) {
  for (const ch of text) {
    fireEvent.click(screen.getByRole('button', { name: `Letter ${ch}` }));
  }
}

describe('ClozeSpellingPractice component', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('shows blanked sentence + definition without auto-playing audio and accepts unhinted recall', () => {
    const words = createStarterWords();
    const target = words.find((w) => w.word === 'imminent')!;
    const onComplete = vi.fn();

    const { container } = render(
      <ClozeSpellingPractice
        word={target}
        settings={{ ...DEFAULT_SETTINGS, autoPlayWordAudio: true }}
        onComplete={onComplete}
      />
    );

    // Does NOT auto-play spoken word even when autoPlayWordAudio=true
    expect(speakText).not.toHaveBeenCalled();
    expect(screen.getByText(/______/)).toBeTruthy();
    expect(container.querySelector('.spelling-keyboard-dock')).not.toBeNull();

    tapLetters('imminent');
    fireEvent.click(screen.getByRole('button', { name: 'Check spelling' }));
    expect(screen.getByText('Spot on — recalled and spelled accurately')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Next word' }));
    expect(onComplete).toHaveBeenCalledWith('correct', undefined);
  });

  it('marks outcome as hinted when the student taps Hear word (hint)', () => {
    const words = createStarterWords();
    const target = words.find((w) => w.word === 'imminent')!;
    const onComplete = vi.fn();

    render(
      <ClozeSpellingPractice
        word={target}
        settings={DEFAULT_SETTINGS}
        onComplete={onComplete}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Hear word (hint)' }));
    expect(speakText).toHaveBeenCalledTimes(1);

    tapLetters('imminent');
    fireEvent.click(screen.getByRole('button', { name: 'Check spelling' }));
    expect(screen.getByText('Spelled correctly (with a hint)')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Next word' }));
    expect(onComplete).toHaveBeenCalledWith('hinted', undefined);
  });
});
