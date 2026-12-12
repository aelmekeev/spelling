// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClozeChoicePractice } from '../src/components/ClozeChoicePractice.tsx';
import { createStarterWords } from '../src/lib/starterWords.ts';
import { DEFAULT_SETTINGS } from '../src/types/word.ts';

vi.mock('../src/lib/audio.ts', () => ({
  speakText: vi.fn(async () => ({ usedFallback: false })),
  stopSpeaking: vi.fn(),
}));

describe('ClozeChoicePractice component', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('displays a blanked example sentence with 4 word options and reports correct on right pick', () => {
    const words = createStarterWords();
    const target = words.find((w) => w.word === 'benevolent')!;
    const onComplete = vi.fn();

    render(
      <ClozeChoicePractice
        word={target}
        allWords={words}
        settings={DEFAULT_SETTINGS}
        onComplete={onComplete}
      />
    );

    // Sentence is blanked (contains ______)
    expect(screen.getByText(/______/)).toBeTruthy();

    // 4 choice buttons rendered
    const group = screen.getByRole('group', { name: 'Word options' });
    const buttons = group.querySelectorAll('button');
    expect(buttons.length).toBe(4);

    // Click the target word button
    const correctBtn = screen.getByRole('button', { name: /benevolent/i });
    fireEvent.click(correctBtn);

    expect(screen.getByText('Fits naturally in the sentence')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next word' }));
    expect(onComplete).toHaveBeenCalledWith('correct', undefined);
  });
});
