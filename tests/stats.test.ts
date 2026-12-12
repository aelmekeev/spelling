import { describe, expect, it } from 'vitest';
import { buildUserStatsFromAggregates } from '../shared/stats.ts';
import { createStarterWords } from '../src/lib/starterWords.ts';

describe('aggregated user statistics', () => {
  it('computes unbounded totals from SQL mode/outcome aggregates while capping recentEvents at 25', () => {
    const words = createStarterWords();
    words[0].progress.spelling = {
      box: 3,
      streak: 3,
      attempts: 5,
      correct: 5,
      nextReviewAt: '2026-12-20T00:00:00.000Z',
    };
    words[1].progress.spelling = {
      box: 1,
      streak: 0,
      attempts: 4,
      correct: 1,
      nextReviewAt: '2026-12-12T00:00:00.000Z',
    };

    const recent30 = Array.from({ length: 30 }, (_, idx) => ({
      id: `ev_${idx}`,
      word: words[0].word,
      mode: 'spelling',
      outcome: 'correct',
      createdAt: '2026-12-12T10:00:00.000Z',
    }));

    const stats = buildUserStatsFromAggregates(
      words,
      {
        attempts7d: 180,
        attempts30d: 720,
        modeOutcomes: [
          { mode: 'spelling', outcome: 'correct', count: 800 },
          { mode: 'spelling', outcome: 'hinted', count: 50 },
          { mode: 'spelling', outcome: 'incorrect', count: 150 },
          { mode: 'meaning', outcome: 'correct', count: 600 },
          { mode: 'explain', outcome: 'spot_on', count: 40 },
          { mode: 'explain', outcome: 'almost', count: 15 },
        ],
      },
      recent30
    );

    expect(stats.attempts7d).toBe(180);
    expect(stats.attempts30d).toBe(720);
    expect(stats.byMode.spelling).toEqual({
      attempts: 1000,
      confident: 800,
      hinted: 50,
      missed: 150,
    });
    expect(stats.byMode.meaning).toEqual({
      attempts: 600,
      confident: 600,
      hinted: 0,
      missed: 0,
    });
    expect(stats.byMode.explain).toEqual({
      attempts: 55,
      spotOn: 40,
      almost: 15,
      notQuite: 0,
    });
    expect(stats.recentEvents.length).toBe(25);
    expect(stats.trickyWords[0]?.id).toBe(words[1].id);
  });
});
