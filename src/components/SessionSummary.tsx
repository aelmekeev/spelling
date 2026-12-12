import { formatPracticeModeLabel } from '../lib/spacedRepetition.ts';
import type { SessionResultItem } from '../types/word.ts';

interface SessionSummaryProps {
  results: SessionResultItem[];
  onPracticeAgain: () => void;
  onPracticeTricky: () => void;
  onBackHome: () => void;
}

export function SessionSummary({
  results,
  onPracticeAgain,
  onPracticeTricky,
  onBackHome,
}: SessionSummaryProps) {
  const strongCount = results.filter(
    (r) => r.outcome === 'correct' || r.outcome === 'spot_on'
  ).length;
  const revisitItems = results.filter(
    (r) => r.outcome === 'incorrect' || r.outcome === 'not_quite' || r.outcome === 'almost'
  );

  return (
    <section className="card" aria-label="Session complete">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
        <div>
          <span className="spelling-stage-label">Session complete</span>
          <h1 className="page-title" style={{ marginTop: 4 }}>
            {strongCount} of {results.length} confident
          </h1>
          <p className="page-subtitle">
            {revisitItems.length === 0
              ? 'Clean run. Every word has moved forward in your review schedule.'
              : 'Words marked for review will reappear sooner in your next session.'}
          </p>
        </div>

        <ul className="word-list" role="list">
          {results.map((item, idx) => {
            const label =
              item.outcome === 'correct' || item.outcome === 'spot_on'
                ? 'Confident'
                : item.outcome === 'hinted' || item.outcome === 'almost'
                  ? 'With help'
                  : 'Revisit';
            const badgeClass =
              item.outcome === 'correct' || item.outcome === 'spot_on'
                ? 'badge-mastered'
                : item.outcome === 'hinted' || item.outcome === 'almost'
                  ? 'badge-learning'
                  : 'badge';

            return (
              <li key={`${item.wordId}-${idx}`} className="word-row" style={{ padding: '12px 16px' }}>
                <div>
                  <span className="word-row-word" style={{ fontSize: '1.1rem' }}>
                    {item.word}
                  </span>
                  <span className="field-hint" style={{ marginLeft: 10 }}>
                    {formatPracticeModeLabel(item.mode)}
                  </span>
                  {item.detail ? (
                    <div className="field-hint" style={{ marginTop: 2 }}>
                      {item.detail}
                    </div>
                  ) : null}
                </div>
                <span className={`badge ${badgeClass}`}>{label}</span>
              </li>
            );
          })}
        </ul>

        <div className="toolbar-group">
          <button type="button" className="btn btn-primary" onClick={onPracticeAgain}>
            Start another session
          </button>
          {revisitItems.length > 0 ? (
            <button type="button" className="btn btn-soft" onClick={onPracticeTricky}>
              Revisit tricky words
            </button>
          ) : null}
          <button type="button" className="btn" onClick={onBackHome}>
            Back to home
          </button>
        </div>
      </div>
    </section>
  );
}
