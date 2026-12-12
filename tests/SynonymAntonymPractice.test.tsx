// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SynonymAntonymPractice } from '../src/components/SynonymAntonymPractice.tsx';
import { createStarterWords } from '../src/lib/starterWords.ts';
import { DEFAULT_SETTINGS } from '../src/types/word.ts';

vi.mock('../src/lib/audio.ts', () => ({
  speakText: vi.fn(async () => ({ source: 'gemini-cache' })),
  stopSpeaking: vi.fn(),
}));

describe('SynonymAntonymPractice component', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('shows Closest/Opposite pill badge, 4 options, and reports correct when the matching synonym is selected', () => {
    const words = createStarterWords();
    const target = {
      ...words.find((w) => w.word === 'benevolent')!,
      synonyms: ['kind-hearted'],
      antonyms: [],
    };
    const onComplete = vi.fn();

    render(
      <SynonymAntonymPractice
        word={target}
        allWords={words}
        settings={DEFAULT_SETTINGS}
        onComplete={onComplete}
      />
    );

    expect(screen.getByText('Closest in meaning (Synonym)')).toBeTruthy();
    expect(screen.getByText('benevolent')).toBeTruthy();

    const group = screen.getByRole('group', { name: 'Word options' });
    expect(group.querySelectorAll('button').length).toBe(4);

    fireEvent.click(screen.getByRole('button', { name: /kind-hearted/i }));
    expect(screen.getByText(/Spot on — “kind-hearted” is closest in meaning/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Next word' }));
    expect(onComplete).toHaveBeenCalledWith('correct', undefined);
  });

  it('shows Opposite badge for antonym-only words and reports incorrect when a distractor is picked', () => {
    const words = createStarterWords();
    const target = {
      ...words.find((w) => w.word === 'benevolent')!,
      synonyms: [],
      antonyms: ['cruel'],
    };
    const onComplete = vi.fn();

    render(
      <SynonymAntonymPractice
        word={target}
        allWords={words}
        settings={DEFAULT_SETTINGS}
        onComplete={onComplete}
      />
    );

    expect(screen.getByText('Opposite in meaning (Antonym)')).toBeTruthy();

    const group = screen.getByRole('group', { name: 'Word options' });
    const wrongBtn = [...group.querySelectorAll('button')].find(
      (btn) => !/cruel/i.test(btn.textContent ?? '')
    )!;
    fireEvent.click(wrongBtn);

    expect(screen.getByText(/Not quite — “cruel” is the opposite/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next word' }));
    expect(onComplete).toHaveBeenCalledWith('incorrect', expect.stringContaining('Chose "'));
  });
});
