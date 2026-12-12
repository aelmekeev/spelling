import { describe, expect, it } from 'vitest';
import { defaultWordProgress } from '../shared/validation.ts';
import {
  buildPracticeSession,
  computeLibraryStats,
  updateWordProgressForMode,
} from '../src/lib/spacedRepetition.ts';
import { createStarterWords } from '../src/lib/starterWords.ts';

describe('spaced repetition', () => {
  it('tracks spelling and meaning mastery independently', () => {
    const start = defaultWordProgress('2026-12-05T10:00:00.000Z');
    const afterSpelling = updateWordProgressForMode(
      start,
      'spelling',
      'correct',
      new Date('2026-12-05T10:00:00.000Z')
    );
    expect(afterSpelling.spelling.box).toBe(1);
    expect(afterSpelling.meaning.box).toBe(0);

    const afterMiss = updateWordProgressForMode(
      afterSpelling,
      'spelling',
      'incorrect',
      new Date('2026-12-06T10:00:00.000Z')
    );
    expect(afterMiss.spelling.box).toBe(0);
    expect(afterMiss.spelling.streak).toBe(0);
  });

  it('builds a session respecting count and tag filter', () => {
    const words = createStarterWords();
    const cards = buildPracticeSession({
      words,
      mode: 'spelling',
      count: 3,
      tagFilter: 'Tricky Spelling',
    });
    expect(cards.length).toBe(3);
    expect(cards.every((c) => c.word.tags.includes('Tricky Spelling'))).toBe(true);
  });

  it('excludes flagged words from practice sessions and due counts', () => {
    const words = createStarterWords();
    words[0].flagged = true;
    words[1].flagged = true;

    const spellingCards = buildPracticeSession({ words, mode: 'spelling', count: 10 });
    expect(spellingCards.length).toBe(words.length - 2);
    expect(spellingCards.every((c) => !c.word.flagged)).toBe(true);

    const meaningCards = buildPracticeSession({ words, mode: 'meaning', count: 10 });
    expect(meaningCards.every((c) => !c.word.flagged)).toBe(true);

    const stats = computeLibraryStats(words);
    expect(stats.dueSpelling).toBe(words.length - 2);
  });
});
