import { describe, expect, it } from 'vitest';
import { defaultWordProgress } from '../shared/validation.ts';
import {
  buildPracticeSession,
  computeLibraryStats,
  isBrandNewWord,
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

  it('caps cloze_choice meaning progress at Box 2 (Familiar) without demoting mastered words', () => {
    const t = new Date('2026-12-12T10:00:00.000Z');
    let prog = defaultWordProgress(t.toISOString());

    // Box 0 -> 1 -> 2 -> stays at 2 (cannot reach Mastered via cloze_choice alone)
    prog = updateWordProgressForMode(prog, 'cloze_choice', 'correct', t);
    expect(prog.meaning.box).toBe(1);
    prog = updateWordProgressForMode(prog, 'cloze_choice', 'correct', t);
    expect(prog.meaning.box).toBe(2);
    prog = updateWordProgressForMode(prog, 'cloze_choice', 'correct', t);
    expect(prog.meaning.box).toBe(2);
    expect(prog.meaning.attempts).toBe(3);
    expect(prog.meaning.correct).toBe(3);

    // Direct Meaning card promotes Box 2 -> 3 (Mastered)
    prog = updateWordProgressForMode(prog, 'meaning', 'correct', t);
    expect(prog.meaning.box).toBe(3);

    // Doing cloze_choice on an already Mastered word never demotes it
    prog = updateWordProgressForMode(prog, 'cloze_choice', 'correct', t);
    expect(prog.meaning.box).toBe(3);

    // Missing a cloze_choice card resets meaning to Box 0
    prog = updateWordProgressForMode(prog, 'cloze_choice', 'incorrect', t);
    expect(prog.meaning.box).toBe(0);
    expect(prog.spelling.attempts).toBe(0);
  });

  it('advances both spelling and meaning uncapped on unhinted cloze_spelling, and spelling-only on hint/miss', () => {
    const t = new Date('2026-12-12T10:00:00.000Z');
    let prog = defaultWordProgress(t.toISOString());

    // 3 unhinted correct cloze_spelling answers advance BOTH tracks to Box 3 (Mastered)
    for (let i = 0; i < 3; i++) {
      prog = updateWordProgressForMode(prog, 'cloze_spelling', 'correct', t);
    }
    expect(prog.spelling.box).toBe(3);
    expect(prog.meaning.box).toBe(3);

    // Hinted cloze_spelling caps spelling at Box 1 but leaves meaning Box 3 untouched
    const afterHint = updateWordProgressForMode(prog, 'cloze_spelling', 'hinted', t);
    expect(afterHint.spelling.box).toBe(1);
    expect(afterHint.meaning.box).toBe(3);

    // Incorrect cloze_spelling drops spelling to Box 0 without penalising meaning
    const afterMiss = updateWordProgressForMode(prog, 'cloze_spelling', 'incorrect', t);
    expect(afterMiss.spelling.box).toBe(0);
    expect(afterMiss.meaning.box).toBe(3);
  });

  it('mixes all 5 non-Beta modes (never explain) in Mixed sessions and caps synonym_antonym at Box 2', () => {
    const t = new Date('2026-12-12T10:00:00.000Z');
    let synProg = defaultWordProgress(t.toISOString());
    synProg = updateWordProgressForMode(synProg, 'synonym_antonym', 'correct', t);
    expect(synProg.meaning.box).toBe(1);
    synProg = updateWordProgressForMode(synProg, 'synonym_antonym', 'correct', t);
    expect(synProg.meaning.box).toBe(2);
    synProg = updateWordProgressForMode(synProg, 'synonym_antonym', 'correct', t);
    expect(synProg.meaning.box).toBe(2); // capped at Familiar

    const words = createStarterWords();
    const cards = buildPracticeSession({ words, mode: 'mixed', count: words.length });
    const modes = new Set(cards.map((c) => c.mode));

    expect(cards.length).toBe(words.length);
    expect(modes.has('explain')).toBe(false);
    expect(modes.has('spelling')).toBe(true);
    expect(modes.has('meaning')).toBe(true);
    expect(modes.has('cloze_choice')).toBe(true);
    expect(modes.has('cloze_spelling')).toBe(true);
    expect(modes.has('synonym_antonym')).toBe(true);

    // Cloze modes skip words without example sentences
    const noSentences = words.map((w, idx) => (idx === 0 ? { ...w, exampleSentences: [] } : w));
    const clozeCards = buildPracticeSession({
      words: noSentences,
      mode: 'cloze_choice',
      count: 10,
    });
    expect(clozeCards.length).toBe(words.length - 1);
    expect(clozeCards.some((c) => c.word.id === words[0].id)).toBe(false);

    // Synonyms & Antonyms skips words without synonyms or antonyms
    const noSynAnt = words.map((w, idx) =>
      idx === 0 ? { ...w, synonyms: [], antonyms: [] } : w
    );
    const synAntCards = buildPracticeSession({
      words: noSynAnt,
      mode: 'synonym_antonym',
      count: 10,
    });
    expect(synAntCards.length).toBe(words.length - 1);
    expect(synAntCards.some((c) => c.word.id === words[0].id)).toBe(false);
  });

  it('detects brand-new words only when attempts are 0 across all tracks', () => {
    const [word] = createStarterWords();
    expect(isBrandNewWord(word)).toBe(true);

    const afterSpelling = {
      ...word,
      progress: updateWordProgressForMode(word.progress, 'spelling', 'correct'),
    };
    expect(isBrandNewWord(afterSpelling)).toBe(false);

    const afterExplain = {
      ...word,
      progress: {
        ...word.progress,
        explain: { attempts: 1, lastVerdict: 'almost' as const },
      },
    };
    expect(isBrandNewWord(afterExplain)).toBe(false);
  });
});
