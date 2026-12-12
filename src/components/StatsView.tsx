import { formatPracticeModeLabel } from '../lib/spacedRepetition.ts';
import type { UserStats } from '../types/word.ts';
import { StudyRhythmCard } from './StudyRhythmCard.tsx';

interface StatsViewProps {
  title: string;
  subtitle?: string;
  stats: UserStats;
  dailyGoal?: number;
  onBack?: () => void;
}

function pct(part: number, total: number): string {
  if (!total) return '—';
  return `${Math.round((part / total) * 100)}%`;
}

function formatOutcome(outcome: string): { label: string; cls: string } {
  if (outcome === 'correct' || outcome === 'spot_on') {
    return { label: outcome === 'spot_on' ? 'Spot on' : 'Confident', cls: 'badge-mastered' };
  }
  if (outcome === 'hinted' || outcome === 'almost') {
    return { label: outcome === 'almost' ? 'Almost' : 'With hint', cls: 'badge-learning' };
  }
  return { label: 'Revisit', cls: '' };
}

export function StatsView({ title, subtitle, stats, dailyGoal, onBack }: StatsViewProps) {
  return (
    <div className="dashboard-stack">
      {onBack ? (
        <div className="hero-row">
          <div>
            <h1 id="main-heading" className="page-title" tabIndex={-1}>
              {title}
            </h1>
            {subtitle ? <p className="page-subtitle">{subtitle}</p> : null}
          </div>
          <button type="button" className="btn" onClick={onBack}>
            ← Back
          </button>
        </div>
      ) : (
        <h1 id="main-heading" className="visually-hidden" tabIndex={-1}>
          {title}
        </h1>
      )}

      <div className="stats-strip" aria-label="Progress overview">
        <div className="stat-tile">
          <div className="stat-value">{stats.totalWords}</div>
          <div className="stat-label">Words in notebook</div>
        </div>
        <div className="stat-tile">
          <div className="stat-value">{stats.mastery.spelling.mastered}</div>
          <div className="stat-label">Spelling mastered</div>
        </div>
        <div className="stat-tile">
          <div className="stat-value">{stats.mastery.meaning.mastered}</div>
          <div className="stat-label">Meaning mastered</div>
        </div>
        <div className="stat-tile">
          <div className="stat-value">{stats.attempts7d}</div>
          <div className="stat-label">Practice cards (7 days)</div>
        </div>
      </div>

      {stats.dailyActivity ? (
        <StudyRhythmCard dailyActivity={stats.dailyActivity} dailyGoal={dailyGoal} />
      ) : null}

      <div className="stats-panels-grid">
        <section className="card">
          <h2 style={{ margin: '0 0 12px', fontSize: '1.05rem' }}>Mastery Breakdown</h2>
          <table className="stats-table">
            <caption className="visually-hidden">Mastery stages by skill</caption>
            <thead>
              <tr>
                <th scope="col">Stage</th>
                <th scope="col">Spelling</th>
                <th scope="col">Meaning</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">Mastered</th>
                <td>{stats.mastery.spelling.mastered}</td>
                <td>{stats.mastery.meaning.mastered}</td>
              </tr>
              <tr>
                <th scope="row">Familiar</th>
                <td>{stats.mastery.spelling.familiar}</td>
                <td>{stats.mastery.meaning.familiar}</td>
              </tr>
              <tr>
                <th scope="row">Learning</th>
                <td>{stats.mastery.spelling.learning}</td>
                <td>{stats.mastery.meaning.learning}</td>
              </tr>
              <tr>
                <th scope="row">New</th>
                <td>{stats.mastery.spelling.new}</td>
                <td>{stats.mastery.meaning.new}</td>
              </tr>
            </tbody>
          </table>
        </section>

        <section className="card">
          <h2 style={{ margin: '0 0 12px', fontSize: '1.05rem' }}>Accuracy by Mode</h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="card-subtle">
              <strong>Spelling</strong>
              <div className="field-hint" style={{ marginTop: 4 }}>
                {stats.byMode.spelling.attempts} attempts ·{' '}
                {pct(stats.byMode.spelling.confident, stats.byMode.spelling.attempts)} first-try
                confident · {stats.byMode.spelling.hinted} hinted · {stats.byMode.spelling.missed}{' '}
                missed
              </div>
            </div>
            <div className="card-subtle">
              <strong>Meaning</strong>
              <div className="field-hint" style={{ marginTop: 4 }}>
                {stats.byMode.meaning.attempts} attempts ·{' '}
                {pct(stats.byMode.meaning.confident, stats.byMode.meaning.attempts)} confident ·{' '}
                {stats.byMode.meaning.hinted} with clue · {stats.byMode.meaning.missed} missed
              </div>
            </div>
            <div className="card-subtle">
              <strong>Explain Aloud</strong>
              <div className="field-hint" style={{ marginTop: 4 }}>
                {stats.byMode.explain.attempts} attempts · {stats.byMode.explain.spotOn} spot on ·{' '}
                {stats.byMode.explain.almost} almost · {stats.byMode.explain.notQuite} not quite
              </div>
            </div>
          </div>
        </section>
      </div>

      <section className="card">
        <h2 style={{ margin: '0 0 12px', fontSize: '1.05rem' }}>Words Needing Extra Practice</h2>
        {stats.trickyWords.length === 0 ? (
          <p className="field-hint" style={{ margin: 0 }}>
            No tricky words flagged right now — keep up the steady practice.
          </p>
        ) : (
          <ul className="word-list" role="list">
            {stats.trickyWords.map((w) => (
              <li key={w.id} className="word-row" style={{ padding: '12px 16px' }}>
                <span className="word-row-word" style={{ fontSize: '1.1rem' }}>
                  {w.word}
                </span>
                <div className="word-row-badges">
                  <span className="badge">
                    Spelling: {w.spellingCorrect}/{w.spellingAttempts}
                  </span>
                  <span className="badge">
                    Meaning: {w.meaningCorrect}/{w.meaningAttempts}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card">
        <h2 style={{ margin: '0 0 12px', fontSize: '1.05rem' }}>Recent Activity</h2>
        {stats.recentEvents.length === 0 ? (
          <p className="field-hint" style={{ margin: 0 }}>
            No practice sessions recorded yet.
          </p>
        ) : (
          <ul className="word-list" role="list">
            {stats.recentEvents.map((ev) => {
              const badge = formatOutcome(ev.outcome);
              return (
                <li key={ev.id} className="word-row" style={{ padding: '10px 14px' }}>
                  <div>
                    <strong style={{ fontFamily: 'var(--font-serif)', fontSize: '1.05rem' }}>
                      {ev.word}
                    </strong>
                    <span className="field-hint" style={{ marginLeft: 10 }}>
                      {formatPracticeModeLabel(ev.mode)}
                    </span>
                    <span className="field-hint" style={{ marginLeft: 10 }}>
                      {new Date(ev.createdAt).toLocaleString('en-GB', {
                        day: 'numeric',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                  <span className={`badge ${badge.cls}`}>{badge.label}</span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
