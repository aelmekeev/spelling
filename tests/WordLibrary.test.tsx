// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultWordProgress } from '../shared/validation.ts';
import { WordLibrary } from '../src/components/WordLibrary.tsx';
import * as audioLib from '../src/lib/audio.ts';
import { DEFAULT_SETTINGS, type WordEntry } from '../src/types/word.ts';

function makeWord(index: number, overrides: Partial<WordEntry> = {}): WordEntry {
  const now = '2026-12-12T10:00:00.000Z';
  const word = overrides.word ?? `word${String(index).padStart(3, '0')}`;
  return {
    id: `w_${index}`,
    word,
    partOfSpeech: 'adjective',
    syllables: word,
    definition: `Definition for ${word}`,
    definitions: [`Definition for ${word}`],
    exampleSentences: [`Example with ${word}.`],
    distractors: ['Decoy 1', 'Decoy 2', 'Decoy 3'],
    synonyms: [],
    antonyms: [],
    spellingTip: '',
    tags: ['General'],
    progress: defaultWordProgress(now),
    flagged: false,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function renderLibrary(words: WordEntry[], overrides?: { onUnflagWord?: (w: WordEntry) => Promise<void> }) {
  return render(
    <WordLibrary
      words={words}
      settings={{ ...DEFAULT_SETTINGS, backendMode: 'remote-server' }}
      onAddWordClick={vi.fn()}
      onReviewCommonWord={vi.fn()}
      onBulkAddedByTag={vi.fn()}
      onQuickSaveWord={vi.fn(async () => {})}
      onEditWord={vi.fn()}
      onDeleteWord={vi.fn(async () => {})}
      onUnflagWord={overrides?.onUnflagWord ?? vi.fn(async () => {})}
      onLoadStarterWords={vi.fn(async () => {})}
    />
  );
}

describe('WordLibrary component', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('paginates lists over 100 words and searches across the entire list including later pages', () => {
    const words = Array.from({ length: 135 }, (_, idx) =>
      makeWord(idx + 1, idx === 120 ? { word: 'crèche', definition: 'A nursery for young children.' } : {})
    );

    renderLibrary(words);

    // Page 1 shows 100 rows
    expect(screen.getAllByRole('listitem').length).toBe(100);
    expect(screen.getByText('Showing 1–100 of 135')).toBeTruthy();
    expect(screen.queryByText('crèche')).toBeNull();

    // Navigate to page 2 -> shows remaining 35 rows including item 121 ("crèche")
    fireEvent.click(screen.getByRole('button', { name: /Next/ }));
    expect(screen.getAllByRole('listitem').length).toBe(35);
    expect(screen.getByText('Showing 101–135 of 135')).toBeTruthy();
    expect(screen.getByText('crèche')).toBeTruthy();

    // Go back to page 1 and search with plain ASCII "creche" -> finds page-2 accented word
    fireEvent.click(screen.getByRole('button', { name: /Previous/ }));
    const searchInput = screen.getByLabelText('Search words');
    fireEvent.change(searchInput, { target: { value: 'creche' } });
    expect(screen.getAllByRole('listitem').length).toBe(1);
    expect(screen.getByText('crèche')).toBeTruthy();
  });

  it('combines tag and spelling/meaning progress filters accurately', () => {
    const masteredProgress = defaultWordProgress();
    masteredProgress.spelling = {
      box: 3,
      streak: 3,
      attempts: 3,
      correct: 3,
      nextReviewAt: '2026-12-20T00:00:00.000Z',
    };

    const learningMeaningProgress = defaultWordProgress();
    learningMeaningProgress.meaning = {
      box: 1,
      streak: 1,
      attempts: 1,
      correct: 1,
      nextReviewAt: '2026-12-13T00:00:00.000Z',
    };

    const words = [
      makeWord(1, { word: 'benevolent', tags: ['Pack A'], progress: masteredProgress }),
      makeWord(2, { word: 'meticulous', tags: ['Pack B'], progress: masteredProgress }),
      makeWord(3, { word: 'ephemeral', tags: ['Pack A'], progress: learningMeaningProgress }),
    ];

    renderLibrary(words);

    // Filter by tag "Pack A" -> 2 words
    fireEvent.change(screen.getByLabelText('Filter by tag'), { target: { value: 'Pack A' } });
    expect(screen.getAllByRole('listitem').length).toBe(2);

    // Combine with "Spelling: Mastered" -> only "benevolent"
    fireEvent.change(screen.getByLabelText('Filter by progress'), {
      target: { value: 'spelling:Mastered' },
    });
    expect(screen.getAllByRole('listitem').length).toBe(1);
    expect(screen.getByText('benevolent')).toBeTruthy();

    // Switch to "Meaning: Learning" -> only "ephemeral"
    fireEvent.change(screen.getByLabelText('Filter by progress'), {
      target: { value: 'meaning:Learning' },
    });
    expect(screen.getAllByRole('listitem').length).toBe(1);
    expect(screen.getByText('ephemeral')).toBeTruthy();
  });

  it('filters flagged words and triggers onUnflagWord when Unflag is clicked', () => {
    const onUnflagWord = vi.fn(async () => {});
    const words = [
      makeWord(1, { word: 'terrify', flagged: true }),
      makeWord(2, { word: 'resilient', flagged: false }),
    ];

    renderLibrary(words, { onUnflagWord });

    const flagFilterBtn = screen.getByRole('button', { name: 'Flagged (1)' });
    fireEvent.click(flagFilterBtn);

    expect(screen.getAllByRole('listitem').length).toBe(1);
    expect(screen.getByText('terrify')).toBeTruthy();
    expect(screen.queryByText('resilient')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Clear flag on terrify' }));
    expect(onUnflagWord).toHaveBeenCalledTimes(1);
    expect(onUnflagWord).toHaveBeenCalledWith(words[0]);
  });

  it('pre-warms word-only audio for the currently filtered list when Download audio is clicked', async () => {
    const prewarmSpy = vi.spyOn(audioLib, 'prewarmWordListAudio').mockResolvedValue({
      completed: 1,
      total: 1,
      downloaded: 1,
      alreadyCached: 0,
      failed: 0,
    });

    const words = [
      makeWord(1, { word: 'benevolent', tags: ['Pack A'], audioVersion: 2 }),
      makeWord(2, { word: 'resilient', tags: ['Pack B'] }),
    ];

    renderLibrary(words);

    // Filter to Pack A so Download audio targets only Pack A words
    fireEvent.change(screen.getByLabelText('Filter by tag'), { target: { value: 'Pack A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Download audio' }));

    await waitFor(() => {
      expect(screen.getByText('Word audio ready on this device (1 downloaded).')).toBeTruthy();
    });

    expect(prewarmSpy).toHaveBeenCalledWith(
      [{ word: 'benevolent', audioVersion: 2 }],
      expect.objectContaining({ ttsProvider: 'gemini-with-fallback' }),
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });
});
