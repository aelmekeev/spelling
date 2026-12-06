import { useMemo, useState } from 'react';
import { unlockAudio } from '../lib/audio.ts';
import { computeLibraryStats } from '../lib/spacedRepetition.ts';
import type { AppSettings, PracticeMode, WordEntry } from '../types/word.ts';

interface HomeDashboardProps {
  words: WordEntry[];
  settings: AppSettings;
  onStartSession: (config: {
    mode: PracticeMode;
    count: number;
    tagFilter: string;
    trickyOnly: boolean;
  }) => void;
  onQuickAddWord: () => void;
  onLoadStarterWords: () => void;
}

const MODE_OPTIONS: Array<{
  id: PracticeMode;
  title: string;
  desc: string;
  badge?: string;
}> = [
  {
    id: 'spelling',
    title: 'Spelling',
    desc: 'Hear the word and type it using the hint-free keyboard.',
  },
  {
    id: 'meaning',
    title: 'Meaning',
    desc: 'Pick the right definition from 4 tricky 11+ choices.',
  },
  {
    id: 'mixed',
    title: 'Mixed Review',
    desc: 'Alternates between spelling and meaning based on what needs practice.',
  },
  {
    id: 'explain',
    title: 'Explain Aloud',
    desc: 'Record your own explanation and get calm tutor feedback.',
    badge: 'Experimental',
  },
];

export function HomeDashboard({
  words,
  settings,
  onStartSession,
  onQuickAddWord,
  onLoadStarterWords,
}: HomeDashboardProps) {
  const [mode, setMode] = useState<PracticeMode>('spelling');
  const [count, setCount] = useState<number>(settings.defaultSessionSize);
  const [tagFilter, setTagFilter] = useState<string>('__all__');
  const [trickyOnly, setTrickyOnly] = useState(false);

  const stats = useMemo(() => computeLibraryStats(words), [words]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const w of words) {
      for (const t of w.tags) set.add(t);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [words]);

  const canStart = words.length > 0;

  return (
    <div className="dashboard-stack">
      <div className="hero-row">
        <div>
          <h1 id="main-heading" className="page-title" tabIndex={-1}>
            Ready for a short practice?
          </h1>
          <p className="page-subtitle">
            Quiet, focused 11+ vocabulary sessions tailored to your own word list.
          </p>
        </div>
        <button type="button" className="btn btn-soft" onClick={onQuickAddWord}>
          + Add a word
        </button>
      </div>

      <div className="stats-strip" aria-label="Wordbook summary">
        <div className="stat-tile">
          <div className="stat-value">{stats.total}</div>
          <div className="stat-label">Words in notebook</div>
        </div>
        <div className="stat-tile">
          <div className="stat-value">{stats.dueSpelling}</div>
          <div className="stat-label">Due for spelling</div>
        </div>
        <div className="stat-tile">
          <div className="stat-value">{stats.spellingMastered}</div>
          <div className="stat-label">Spelling mastered</div>
        </div>
        <div className="stat-tile">
          <div className="stat-value">{stats.meaningMastered}</div>
          <div className="stat-label">Meaning mastered</div>
        </div>
      </div>

      {words.length === 0 ? (
        <section className="card">
          <h2 style={{ marginTop: 0, fontFamily: 'var(--font-serif)' }}>
            Your wordbook is empty
          </h2>
          <p className="page-subtitle" style={{ marginBottom: 18 }}>
            Add your first word one by one, or load 6 example UK 11+ words to try out the spelling
            keyboard and meaning quiz right away.
          </p>
          <div className="toolbar-group">
            <button type="button" className="btn btn-primary" onClick={onQuickAddWord}>
              Add your first word
            </button>
            <button type="button" className="btn" onClick={onLoadStarterWords}>
              Load 6 starter 11+ words
            </button>
          </div>
        </section>
      ) : (
        <section className="card" aria-label="Choose a practice session">
          <h2 style={{ margin: '0 0 14px', fontSize: '1.05rem', fontWeight: 700 }}>
            1. Choose practice mode
          </h2>

          <div className="mode-grid" role="group" aria-label="Practice modes">
            {MODE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className="mode-card"
                aria-pressed={mode === opt.id}
                onClick={() => setMode(opt.id)}
              >
                <span className="mode-card-title">
                  {opt.title}
                  {opt.badge ? <span className="badge badge-experimental">{opt.badge}</span> : null}
                </span>
                <span className="mode-card-desc">{opt.desc}</span>
              </button>
            ))}
          </div>

          <div className="session-controls">
            <div className="field-group">
              <label htmlFor="session-length" className="field-label">
                Session length
              </label>
              <select
                id="session-length"
                className="select-input"
                value={count}
                onChange={(e) => setCount(Number(e.target.value))}
              >
                <option value={5}>5 words (quick)</option>
                <option value={8}>8 words</option>
                <option value={10}>10 words</option>
                <option value={15}>15 words</option>
                <option value={words.length}>All matching ({words.length})</option>
              </select>
            </div>

            {allTags.length > 0 ? (
              <div className="field-group">
                <label htmlFor="session-tag" className="field-label">
                  Word list / tag
                </label>
                <select
                  id="session-tag"
                  className="select-input"
                  value={tagFilter}
                  onChange={(e) => setTagFilter(e.target.value)}
                >
                  <option value="__all__">All words</option>
                  {allTags.map((tag) => (
                    <option key={tag} value={tag}>
                      {tag}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            {stats.trickyCount > 0 ? (
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={trickyOnly}
                  onChange={(e) => setTrickyOnly(e.target.checked)}
                />
                <span>Tricky words only ({stats.trickyCount})</span>
              </label>
            ) : null}

            <div style={{ marginLeft: 'auto' }}>
              <button
                type="button"
                className="btn btn-primary btn-lg"
                disabled={!canStart}
                onClick={() => {
                  unlockAudio();
                  onStartSession({ mode, count, tagFilter, trickyOnly });
                }}
              >
                Start session
              </button>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
