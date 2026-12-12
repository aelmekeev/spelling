import { useMemo, useState } from 'react';
import { unlockAudio } from '../lib/audio.ts';
import { computeLibraryStats } from '../lib/spacedRepetition.ts';
import type { AppSettings, PracticeMode, UserStats, WordEntry } from '../types/word.ts';
import { StudyRhythmCard } from './StudyRhythmCard.tsx';

interface HomeDashboardProps {
  words: WordEntry[];
  settings: AppSettings;
  userStats?: UserStats | null;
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
    desc: 'Listen & type without hints.',
  },
  {
    id: 'meaning',
    title: 'Meaning',
    desc: 'Pick the right meaning.',
  },
  {
    id: 'cloze_choice',
    title: 'Cloze Choice',
    desc: 'Pick the word for the blank.',
  },
  {
    id: 'cloze_spelling',
    title: 'Cloze Spelling',
    desc: 'Recall & spell the missing word.',
  },
  {
    id: 'synonym_antonym',
    title: 'Synonyms & Antonyms',
    desc: 'Find the closest or opposite word.',
  },
  {
    id: 'mixed',
    title: 'Mixed',
    desc: 'All practice modes combined.',
  },
  {
    id: 'explain',
    title: 'Explain',
    desc: 'Speak it aloud for AI check.',
    badge: 'Beta',
  },
];

export function HomeDashboard({
  words,
  settings,
  userStats,
  onStartSession,
  onQuickAddWord,
  onLoadStarterWords,
}: HomeDashboardProps) {
  const [mode, setMode] = useState<PracticeMode>('spelling');
  const [count, setCount] = useState<number>(settings.defaultSessionSize);
  const [listFilter, setListFilter] = useState<string>('__all__');

  const stats = useMemo(() => computeLibraryStats(words), [words]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const w of words) {
      for (const t of w.tags) set.add(t);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [words]);

  const canStart = words.length > 0;

  const launchSession = (selectedMode: PracticeMode) => {
    if (!canStart) return;
    unlockAudio();
    const trickyOnly = listFilter === '__tricky__';
    onStartSession({
      mode: selectedMode,
      count,
      tagFilter: trickyOnly ? '__all__' : listFilter,
      trickyOnly,
    });
  };

  return (
    <div className="dashboard-stack">
      <h1 id="main-heading" className="visually-hidden" tabIndex={-1}>
        Practice
      </h1>

      <div className="stats-strip" aria-label="Wordbook summary">
        <div className="stat-tile">
          <div className="stat-value">{stats.total}</div>
          <div className="stat-label">Words</div>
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

      {userStats?.dailyActivity ? (
        <StudyRhythmCard
          dailyActivity={userStats.dailyActivity}
          dailyGoal={settings.dailyGoal}
          compact
        />
      ) : null}

      {words.length === 0 ? (
        <section className="card">
          <h2 style={{ marginTop: 0, fontFamily: 'var(--font-serif)' }}>
            Your wordbook is empty
          </h2>
          <p className="page-subtitle" style={{ marginBottom: 18 }}>
            Add your first word, or load 6 example UK 11+ words to try out the spelling keyboard and
            meaning quiz right away.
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
          <div className="mode-section-head">
            <h2 style={{ margin: 0, fontSize: '1.02rem', fontWeight: 700 }}>
              Choose practice mode
            </h2>
            <span className="field-hint">Tap selected mode again to start</span>
          </div>

          <div className="mode-grid" role="group" aria-label="Practice modes">
            {MODE_OPTIONS.map((opt) => {
              const isSelected = mode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  className="mode-card"
                  aria-pressed={isSelected}
                  onClick={() => {
                    if (isSelected) {
                      launchSession(opt.id);
                    } else {
                      setMode(opt.id);
                    }
                  }}
                >
                  <span className="mode-card-title">
                    {opt.title}
                    {opt.badge ? (
                      <span className="badge badge-experimental">{opt.badge}</span>
                    ) : null}
                  </span>
                  <span className="mode-card-desc">{opt.desc}</span>
                </button>
              );
            })}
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

            {allTags.length > 0 || stats.trickyCount > 0 ? (
              <div className="field-group">
                <label htmlFor="session-tag" className="field-label">
                  Word list / tag
                </label>
                <select
                  id="session-tag"
                  className="select-input"
                  value={listFilter}
                  onChange={(e) => setListFilter(e.target.value)}
                >
                  <option value="__all__">All words</option>
                  {stats.trickyCount > 0 ? (
                    <option value="__tricky__">
                      Tricky words only ({stats.trickyCount})
                    </option>
                  ) : null}
                  {allTags.map((tag) => (
                    <option key={tag} value={tag}>
                      {tag}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            <div className="session-start-wrap">
              <button
                type="button"
                className="btn btn-primary btn-lg"
                disabled={!canStart}
                onClick={() => launchSession(mode)}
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
