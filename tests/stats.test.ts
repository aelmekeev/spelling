import { describe, expect, it } from 'vitest';
import {
  buildDailyActivitySeries,
  buildUserStatsFromAggregates,
  computeUserStats,
  DEFAULT_DAILY_GOAL,
} from '../shared/stats.ts';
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
          { mode: 'cloze_spelling', outcome: 'correct', count: 20 },
          { mode: 'spelling', outcome: 'hinted', count: 50 },
          { mode: 'spelling', outcome: 'incorrect', count: 150 },
          { mode: 'meaning', outcome: 'correct', count: 600 },
          { mode: 'cloze_choice', outcome: 'correct', count: 25 },
          { mode: 'cloze_choice', outcome: 'incorrect', count: 5 },
          { mode: 'synonym_antonym', outcome: 'correct', count: 10 },
          { mode: 'explain', outcome: 'spot_on', count: 40 },
          { mode: 'explain', outcome: 'almost', count: 15 },
        ],
      },
      recent30
    );

    expect(stats.attempts7d).toBe(180);
    expect(stats.attempts30d).toBe(720);
    expect(stats.byMode.spelling).toEqual({
      attempts: 1020,
      confident: 820,
      hinted: 50,
      missed: 150,
    });
    expect(stats.byMode.meaning).toEqual({
      attempts: 640,
      confident: 635,
      hinted: 0,
      missed: 5,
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

  it('builds a contiguous 7-day dailyActivity series filling missed days with 0 and defaults daily goal to 30', () => {
    expect(DEFAULT_DAILY_GOAL).toBe(30);
    const nowMs = Date.parse('2026-12-12T12:00:00.000Z');
    const series = buildDailyActivitySeries(
      [
        { date: '2026-12-08', count: 14 },
        { date: '2026-12-10', count: 32 },
        { date: '2026-12-12', count: 18 },
      ],
      nowMs,
      7
    );

    expect(series).toEqual([
      { date: '2026-12-06', count: 0 },
      { date: '2026-12-07', count: 0 },
      { date: '2026-12-08', count: 14 },
      { date: '2026-12-09', count: 0 },
      { date: '2026-12-10', count: 32 },
      { date: '2026-12-11', count: 0 },
      { date: '2026-12-12', count: 18 },
    ]);

    const localStats = computeUserStats(
      createStarterWords(),
      [
        { id: '1', word: 'benevolent', mode: 'spelling', outcome: 'correct', createdAt: '2026-12-12T09:00:00.000Z' },
        { id: '2', word: 'benevolent', mode: 'meaning', outcome: 'correct', createdAt: '2026-12-12T09:01:00.000Z' },
        { id: '3', word: 'benevolent', mode: 'cloze_choice', outcome: 'correct', createdAt: '2026-12-10T09:00:00.000Z' },
      ],
      nowMs
    );
    expect(localStats.dailyActivity.length).toBe(7);
    expect(localStats.dailyActivity[6]).toEqual({ date: '2026-12-12', count: 2 });
    expect(localStats.dailyActivity[4]).toEqual({ date: '2026-12-10', count: 1 });
  });
});
