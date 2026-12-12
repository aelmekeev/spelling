// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { StudyRhythmCard } from '../src/components/StudyRhythmCard.tsx';

describe('StudyRhythmCard component', () => {
  afterEach(() => {
    cleanup();
  });

  it('defaults to 30 words/day and shows calm 7-day study rhythm without streak anxiety', () => {
    render(
      <StudyRhythmCard
        dailyActivity={[
          { date: '2026-12-06', count: 0 },
          { date: '2026-12-07', count: 12 },
          { date: '2026-12-08', count: 30 },
          { date: '2026-12-09', count: 0 },
          { date: '2026-12-10', count: 20 },
          { date: '2026-12-11', count: 0 },
          { date: '2026-12-12', count: 15 },
        ]}
      />
    );

    expect(screen.getByText('15 / 30 today')).toBeTruthy();
    expect(
      screen.getByText('Practised 4 of the last 7 days · 77 words reviewed · goal reached 1×')
    ).toBeTruthy();

    const bar = screen.getByRole('progressbar', { name: 'Today’s daily goal progress' });
    expect(bar.getAttribute('aria-valuenow')).toBe('15');
    expect(bar.getAttribute('aria-valuemax')).toBe('30');
    expect(screen.getAllByRole('listitem').length).toBe(7);
  });

  it('shows Goal met badge when today reaches or exceeds 30 words', () => {
    render(
      <StudyRhythmCard
        compact
        dailyActivity={[
          { date: '2026-12-06', count: 0 },
          { date: '2026-12-07', count: 0 },
          { date: '2026-12-08', count: 0 },
          { date: '2026-12-09', count: 0 },
          { date: '2026-12-10', count: 0 },
          { date: '2026-12-11', count: 0 },
          { date: '2026-12-12', count: 34 },
        ]}
      />
    );

    expect(screen.getByText('Goal met · 34/30')).toBeTruthy();
  });

  it('shows calm encouraging message when no days have been practised yet', () => {
    render(
      <StudyRhythmCard
        dailyActivity={[
          { date: '2026-12-06', count: 0 },
          { date: '2026-12-07', count: 0 },
          { date: '2026-12-08', count: 0 },
          { date: '2026-12-09', count: 0 },
          { date: '2026-12-10', count: 0 },
          { date: '2026-12-11', count: 0 },
          { date: '2026-12-12', count: 0 },
        ]}
      />
    );

    expect(
      screen.getByText('Ready whenever you are — aim for 30 words today at your own pace.')
    ).toBeTruthy();
  });
});
