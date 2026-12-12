// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultWordProgress } from '../shared/validation.ts';
import { SpellingPractice } from '../src/components/SpellingPractice.tsx';
import { DEFAULT_SETTINGS, type WordEntry } from '../src/types/word.ts';

vi.mock('../src/lib/audio.ts', () => ({
  speakText: vi.fn(async () => ({ usedFallback: false })),
  stopSpeaking: vi.fn(),
}));

function makeTestWord(word: string): WordEntry {
  const now = '2026-12-12T10:00:00.000Z';
  return {
    id: `w_${word}`,
    word,
    partOfSpeech: 'noun',
    syllables: word,
    definition: `Meaning of ${word}.`,
    definitions: [`Meaning of ${word}.`],
    exampleSentences: [`The toddler stayed at the ${word} today.`],
    distractors: ['Wrong 1', 'Wrong 2', 'Wrong 3'],
    synonyms: [],
    antonyms: [],
    spellingTip: 'Look carefully at each letter.',
    tags: ['Week 1'],
    progress: defaultWordProgress(now),
    createdAt: now,
    updatedAt: now,
  };
}

function tapLetters(text: string) {
  for (const ch of text) {
    fireEvent.click(screen.getByRole('button', { name: `Letter ${ch}` }));
  }
}

describe('SpellingPractice & bottom-anchored CustomKeyboard', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('anchors CustomKeyboard in the bottom dock, accepts plain A-Z for accented words, and hides dock when done', () => {
    const onComplete = vi.fn();
    const { container } = render(
      <SpellingPractice
        word={makeTestWord('crèche')}
        settings={{ ...DEFAULT_SETTINGS, autoPlayWordAudio: false }}
        onComplete={onComplete}
      />
    );

    // Keyboard is anchored inside .spelling-keyboard-dock during attempt
    expect(container.querySelector('.spelling-keyboard-dock')).not.toBeNull();
    expect(screen.getByRole('group', { name: 'Spelling keyboard without hints' })).toBeTruthy();

    // Type "creche" using on-screen keys (no è key required)
    tapLetters('creche');
    fireEvent.click(screen.getByRole('button', { name: 'Check spelling' }));

    // Matches crèche cleanly -> transitions to done and unmounts keyboard dock
    expect(screen.getByText('Spot on — spelled accurately')).toBeTruthy();
    expect(container.querySelector('.spelling-keyboard-dock')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Next word' }));
    expect(onComplete).toHaveBeenCalledWith('correct', undefined);
  });

  it('enters retype stage with diff feedback on mistake and completes as incorrect after clean retype', () => {
    const onComplete = vi.fn();
    const { container } = render(
      <SpellingPractice
        word={makeTestWord('receive')}
        settings={{ ...DEFAULT_SETTINGS, autoPlayWordAudio: false, requireRetypeOnMistake: true }}
        onComplete={onComplete}
      />
    );

    tapLetters('recieve');
    fireEvent.click(screen.getByRole('button', { name: 'Check spelling' }));

    // Retype stage keeps keyboard anchored and displays diff + "Lock in" button
    expect(screen.getByText('Look closely, then type it cleanly once')).toBeTruthy();
    expect(container.querySelector('.spelling-keyboard-dock')).not.toBeNull();
    expect(screen.getByLabelText('Comparison of recieve against receive')).toBeTruthy();

    tapLetters('receive');
    fireEvent.click(screen.getByRole('button', { name: 'Lock in' }));

    expect(screen.getByText('Nicely corrected — saved for extra review')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next word' }));
    expect(onComplete).toHaveBeenCalledWith('incorrect', 'Typed "recieve"');
  });

  it('reveals a plain ASCII first letter for accented words and marks outcome as hinted', () => {
    const onComplete = vi.fn();
    render(
      <SpellingPractice
        word={makeTestWord('éclair')}
        settings={{ ...DEFAULT_SETTINGS, autoPlayWordAudio: false }}
        onComplete={onComplete}
      />
    );

    // First letter hint prefills plain "e" rather than "é"
    fireEvent.click(screen.getByRole('button', { name: 'First letter' }));
    expect(screen.getByLabelText('Typed letters: e')).toBeTruthy();

    tapLetters('clair');
    fireEvent.click(screen.getByRole('button', { name: 'Check spelling' }));
    expect(screen.getByText('Spelled correctly (with a hint)')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Next word' }));
    expect(onComplete).toHaveBeenCalledWith('hinted', undefined);
  });
});
