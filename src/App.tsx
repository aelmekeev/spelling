import { useCallback, useEffect, useState } from 'react';
import type { ExplainVerdict, ValidatedWordInput } from '../shared/validation.ts';
import { AdminDashboard, type AdminTab } from './components/AdminDashboard.tsx';
import { AuthScreen } from './components/AuthScreen.tsx';
import { ClozeChoicePractice } from './components/ClozeChoicePractice.tsx';
import { ClozeSpellingPractice } from './components/ClozeSpellingPractice.tsx';
import { ExplainPractice } from './components/ExplainPractice.tsx';
import { Header, type ActiveTab } from './components/Header.tsx';
import { HomeDashboard } from './components/HomeDashboard.tsx';
import { MeaningPractice } from './components/MeaningPractice.tsx';
import { NewWordIntroCard } from './components/NewWordIntroCard.tsx';
import { SessionSummary } from './components/SessionSummary.tsx';
import { SettingsDialog } from './components/SettingsDialog.tsx';
import { SpellingPractice } from './components/SpellingPractice.tsx';
import { StatsView } from './components/StatsView.tsx';
import { SynonymAntonymPractice } from './components/SynonymAntonymPractice.tsx';
import { WordEditorDialog } from './components/WordEditorDialog.tsx';
import { WordLibrary } from './components/WordLibrary.tsx';
import { prewarmWordListAudio, stopSpeaking } from './lib/audio.ts';
import {
  buildPracticeSession,
  isBrandNewWord,
  updateWordProgressForMode,
} from './lib/spacedRepetition.ts';
import { createStarterWords } from './lib/starterWords.ts';
import {
  deleteWord,
  fetchUserStats,
  flagUserWord,
  importWordsBatch,
  listWords,
  loadSettings,
  saveSettings,
  saveWord,
  saveWordProgress,
  unflagUserWord,
} from './lib/storage/adapter.ts';
import { remoteGetMe } from './lib/storage/remoteApi.ts';
import {
  clearDeviceSession,
  loadDeviceSession,
  saveDeviceSession,
} from './lib/storage/session.ts';
import type {
  AppSettings,
  AuthUser,
  CommonWordEntry,
  PracticeMode,
  SessionCard,
  SessionResultItem,
  StoredSession,
  UserStats,
  WordEntry,
} from './types/word.ts';

interface LastSessionConfig {
  mode: PracticeMode;
  count: number;
  tagFilter: string;
  trickyOnly: boolean;
}

export function App() {
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [session, setSession] = useState<StoredSession | null>(() => loadDeviceSession());
  const [authChecking, setAuthChecking] = useState(false);

  const [words, setWords] = useState<WordEntry[]>([]);
  const [userStats, setUserStats] = useState<UserStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [liveStatus, setLiveStatus] = useState('');

  const [activeTab, setActiveTab] = useState<ActiveTab>('practice');
  const [adminTab, setAdminTab] = useState<AdminTab>('users');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingWord, setEditingWord] = useState<WordEntry | null>(null);
  const [prepopulatedCommon, setPrepopulatedCommon] = useState<CommonWordEntry | null>(null);

  // Active practice session state
  const [sessionCards, setSessionCards] = useState<SessionCard[]>([]);
  const [sessionIndex, setSessionIndex] = useState(0);
  const [sessionResults, setSessionResults] = useState<SessionResultItem[]>([]);
  const [sessionDone, setSessionDone] = useState(false);
  const [introducedWordIds, setIntroducedWordIds] = useState<Set<string>>(() => new Set());
  const [lastSessionConfig, setLastSessionConfig] = useState<LastSessionConfig>({
    mode: 'spelling',
    count: 8,
    tagFilter: '__all__',
    trickyOnly: false,
  });

  const isRemote = settings.backendMode === 'remote-server';
  const authUser: AuthUser | null = isRemote ? session?.user ?? null : null;
  const needsLogin = isRemote && !authUser;
  const isAdmin = authUser?.role === 'admin';
  const inSession = sessionCards.length > 0;

  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
  }, [settings.theme]);

  useEffect(() => {
    if (needsLogin) {
      document.title = 'Sign in | Wordbook 11+';
    } else if (isAdmin) {
      document.title =
        adminTab === 'common' ? 'Common Words | Admin | Wordbook 11+' : 'Users | Admin | Wordbook 11+';
    } else if (inSession) {
      document.title = sessionDone
        ? 'Session Complete | Wordbook 11+'
        : `Practising (${Math.min(sessionIndex + 1, sessionCards.length)}/${sessionCards.length}) | Wordbook 11+`;
    } else if (activeTab === 'words') {
      document.title = 'Word List | Wordbook 11+';
    } else if (activeTab === 'stats') {
      document.title = 'Statistics | Wordbook 11+';
    } else {
      document.title = 'Wordbook 11+ — Spelling & Vocabulary';
    }
  }, [needsLogin, isAdmin, adminTab, activeTab, inSession, sessionDone, sessionIndex, sessionCards.length]);

  // Verify saved session token when in Shared Server mode
  useEffect(() => {
    if (!isRemote) {
      setAuthChecking(false);
      return;
    }
    const stored = loadDeviceSession();
    if (!stored) {
      setSession(null);
      setAuthChecking(false);
      return;
    }
    let active = true;
    setAuthChecking(true);
    remoteGetMe({ serverUrl: settings.serverUrl, token: stored.token })
      .then(({ user }) => {
        if (!active) return;
        const refreshed: StoredSession = { ...stored, user };
        saveDeviceSession(refreshed);
        setSession(refreshed);
      })
      .catch(() => {
        if (!active) return;
        clearDeviceSession();
        setSession(null);
      })
      .finally(() => {
        if (active) setAuthChecking(false);
      });
    return () => {
      active = false;
    };
  }, [isRemote, settings.serverUrl]);

  const refreshWords = useCallback(async (activeSettings: AppSettings) => {
    setLoading(true);
    setBannerError(null);
    try {
      const loaded = await listWords(activeSettings);
      setWords(loaded);
    } catch (err) {
      const status = (err as Error & { status?: number })?.status;
      if (status === 401 && activeSettings.backendMode === 'remote-server') {
        clearDeviceSession();
        setSession(null);
      } else {
        setBannerError(err instanceof Error ? err.message : 'Could not load words from storage.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (needsLogin || authChecking || isAdmin) {
      setLoading(false);
      return;
    }
    void refreshWords(settings);
  }, [needsLogin, authChecking, isAdmin, settings, session?.token, refreshWords]);

  // Refresh statistics (including today's goal & 7-day study bar) on Practice and Stats tabs
  useEffect(() => {
    if (
      (activeTab !== 'stats' && activeTab !== 'practice') ||
      inSession ||
      needsLogin ||
      authChecking ||
      isAdmin
    ) {
      return;
    }
    let active = true;
    fetchUserStats(settings, words)
      .then((s) => {
        if (active) setUserStats(s);
      })
      .catch((err) => {
        if (active && activeTab === 'stats') {
          setBannerError(err instanceof Error ? err.message : 'Could not load stats.');
        }
      });
    return () => {
      active = false;
    };
  }, [activeTab, inSession, needsLogin, authChecking, isAdmin, settings, words]);

  const handleSaveSettings = (next: AppSettings) => {
    saveSettings(next);
    setSettings(next);
    setLiveStatus('Settings saved.');
  };

  const handleAuthenticated = (token: string, user: AuthUser) => {
    const nextSession: StoredSession = { token, user };
    saveDeviceSession(nextSession);
    setSession(nextSession);
    setActiveTab('practice');
    setAdminTab('users');
    setBannerError(null);
    setLiveStatus(`Signed in as ${user.username}.`);
  };

  const handleLogout = () => {
    stopSpeaking();
    clearDeviceSession();
    setSession(null);
    setWords([]);
    setUserStats(null);
    setSessionCards([]);
    setSessionDone(false);
    setBannerError(null);
    setLiveStatus('Signed out and forgotten on this device.');
  };

  const handleStartPreview = (previewToken: string, previewUser: AuthUser) => {
    if (!session || session.user.role !== 'admin') return;
    const nextSession: StoredSession = {
      token: previewToken,
      user: previewUser,
      adminBackup: { token: session.token, user: session.user },
    };
    saveDeviceSession(nextSession);
    setSession(nextSession);
    setActiveTab('practice');
    setSessionCards([]);
    setSessionDone(false);
    setLiveStatus(`Previewing as ${previewUser.username} (read-only debug mode).`);
  };

  const handleExitPreview = () => {
    stopSpeaking();
    const current = loadDeviceSession();
    if (current?.adminBackup) {
      const restored: StoredSession = {
        token: current.adminBackup.token,
        user: current.adminBackup.user,
      };
      saveDeviceSession(restored);
      setSession(restored);
      setSessionCards([]);
      setSessionDone(false);
      setAdminTab('users');
      setLiveStatus('Returned to Admin console.');
    } else {
      handleLogout();
    }
  };

  const handleSaveWord = async (
    input: ValidatedWordInput & { commonWordId?: string },
    existing?: WordEntry
  ) => {
    const saved = await saveWord(settings, input, existing);
    setWords((prev) => {
      const idx = prev.findIndex((w) => w.id === saved.id);
      if (idx === -1) return [saved, ...prev];
      const next = [...prev];
      next[idx] = saved;
      return next;
    });
    setLiveStatus(
      authUser?.readOnly
        ? `Preview only: "${saved.word}" was not saved to ${authUser.username}'s list.`
        : `Saved ${saved.word}.`
    );
  };

  const handleDeleteWord = async (id: string) => {
    await deleteWord(settings, id);
    setWords((prev) => prev.filter((w) => w.id !== id));
    setLiveStatus(authUser?.readOnly ? 'Preview only: deletion not saved.' : 'Word deleted.');
  };

  const handleUnflagWord = async (word: WordEntry) => {
    const updated = await unflagUserWord(settings, word);
    setWords((prev) => prev.map((w) => (w.id === word.id ? { ...w, ...updated, flagged: false } : w)));
    setLiveStatus(
      authUser?.readOnly
        ? `Preview only: "${word.word}" unflag not saved.`
        : `Cleared flag on ${word.word}.`
    );
  };

  const handleLoadStarterWords = async () => {
    const starters = createStarterWords();
    const existingLower = new Set(words.map((w) => w.word.toLowerCase()));
    const fresh = starters.filter((s) => !existingLower.has(s.word.toLowerCase()));
    if (fresh.length === 0) return;
    await importWordsBatch(settings, fresh);
    await refreshWords(settings);
    setLiveStatus(`Loaded ${fresh.length} starter 11+ words.`);
  };

  const startSession = (config: LastSessionConfig) => {
    const cards = buildPracticeSession({
      words,
      mode: config.mode,
      count: config.count,
      tagFilter: config.tagFilter,
      trickyOnly: config.trickyOnly,
    });
    if (cards.length === 0) {
      setBannerError(
        config.mode === 'meaning'
          ? 'No matching words have a definition yet. Add definitions in Words first.'
          : config.mode === 'cloze_choice'
            ? 'No matching words have an example sentence yet. Add example sentences in Words first.'
            : config.mode === 'cloze_spelling'
              ? 'No matching words have both a definition and an example sentence yet.'
              : config.mode === 'synonym_antonym'
                ? 'No matching words have synonyms or antonyms yet. Edit or auto-fill words in Words first.'
                : 'No words match those filters yet.'
      );
      return;
    }
    setBannerError(null);
    setLastSessionConfig(config);
    setSessionCards(cards);
    setSessionIndex(0);
    setSessionResults([]);
    setSessionDone(false);
    setIntroducedWordIds(new Set());
    setActiveTab('practice');
  };

  const exitSession = () => {
    stopSpeaking();
    setSessionCards([]);
    setSessionIndex(0);
    setSessionResults([]);
    setSessionDone(false);
    setIntroducedWordIds(new Set());
  };

  const handleCardComplete = async (
    outcome: 'correct' | 'hinted' | 'incorrect' | ExplainVerdict,
    detail?: string
  ) => {
    const current = sessionCards[sessionIndex];
    if (!current) return;

    const nextProgress = updateWordProgressForMode(
      current.word.progress,
      current.mode,
      outcome
    );

    // Optimistically update local UI state, then reconcile with authoritative server progress
    setWords((prev) =>
      prev.map((w) => (w.id === current.word.id ? { ...w, progress: nextProgress } : w))
    );
    try {
      const saved = await saveWordProgress(settings, current.word, nextProgress, {
        mode: current.mode,
        outcome,
      });
      if (saved?.progress) {
        setWords((prev) =>
          prev.map((w) => (w.id === current.word.id ? { ...w, progress: saved.progress } : w))
        );
      }
    } catch {
      // Non-blocking during practice
    }

    const resultItem: SessionResultItem = {
      wordId: current.word.id,
      word: current.word.word,
      mode: current.mode,
      outcome,
      detail,
    };
    const nextResults = [...sessionResults, resultItem];
    setSessionResults(nextResults);

    if (sessionIndex + 1 >= sessionCards.length) {
      setSessionDone(true);
    } else {
      setSessionIndex((i) => i + 1);
    }
  };

  const handleFlagCurrentCard = () => {
    const current = sessionCards[sessionIndex];
    if (!current || sessionDone) return;

    stopSpeaking();
    const flaggedWord = current.word;
    const nowIso = new Date().toISOString();

    // Mark flagged immediately in UI and notify backend (also flags common_words for Admin)
    setWords((prev) =>
      prev.map((w) =>
        w.id === flaggedWord.id ? { ...w, flagged: true, flaggedAt: nowIso } : w
      )
    );
    void flagUserWord(settings, flaggedWord, current.mode)
      .then((saved) => {
        if (!saved) return;
        setWords((prev) => prev.map((w) => (w.id === saved.id ? saved : w)));
      })
      .catch(() => {
        // Non-blocking during practice
      });

    setLiveStatus(
      authUser?.readOnly
        ? `Preview only: flagged "${flaggedWord.word}" (not saved) and skipped.`
        : `Flagged "${flaggedWord.word}" for review and skipped.`
    );

    // Drop the flagged card without recording progress or adding to sessionResults
    const remaining = sessionCards.filter((_, idx) => idx !== sessionIndex);
    if (remaining.length === 0) {
      exitSession();
      return;
    }
    setSessionCards(remaining);
    if (sessionIndex >= remaining.length) {
      setSessionDone(true);
    }
  };

  const flaggedWordCount = words.reduce((acc, w) => acc + (w.flagged ? 1 : 0), 0);
  const currentCard = sessionCards[sessionIndex] ?? null;

  // Silently pre-warm word-only audio for the next 2 upcoming session cards (never sentences)
  useEffect(() => {
    if (!inSession || sessionDone) return;
    const upcoming = sessionCards
      .slice(sessionIndex + 1, sessionIndex + 3)
      .map((card) => ({ word: card.word.word, audioVersion: card.word.audioVersion }));
    if (upcoming.length === 0) return;

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void prewarmWordListAudio(upcoming, settings, { signal: controller.signal });
    }, 250);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [inSession, sessionDone, sessionCards, sessionIndex, settings]);

  const progressPct =
    sessionCards.length > 0
      ? Math.round(((sessionDone ? sessionCards.length : sessionIndex) / sessionCards.length) * 100)
      : 0;

  return (
    <div className="app-shell">
      <Header
        activeTab={activeTab}
        adminTab={adminTab}
        inSession={inSession}
        hideNav={needsLogin || authChecking}
        wordCount={words.length}
        flaggedWordCount={flaggedWordCount}
        authUser={authUser}
        onSelectTab={(tab) => {
          if (inSession) exitSession();
          setActiveTab(tab);
        }}
        onSelectAdminTab={(tab) => setAdminTab(tab)}
        onOpenSettings={() => setSettingsOpen(true)}
        onLogout={handleLogout}
        onExitPreview={handleExitPreview}
      />

      <main id="main-content" className="app-main">
        <div className="visually-hidden" aria-live="polite">
          {liveStatus}
        </div>

        {bannerError ? (
          <div
            className="inline-banner inline-banner-error"
            role="alert"
            style={{
              marginBottom: 16,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
            }}
          >
            <span>{bannerError}</span>
            <button type="button" className="btn btn-sm" onClick={() => setBannerError(null)}>
              Dismiss
            </button>
          </div>
        ) : null}

        {authChecking ? (
          <div className="card">
            <p style={{ margin: 0, color: 'var(--ink-muted)' }}>Checking your session…</p>
          </div>
        ) : needsLogin ? (
          <AuthScreen
            settings={settings}
            onAuthenticated={handleAuthenticated}
          />
        ) : isAdmin ? (
          <AdminDashboard
            activeTab={adminTab}
            settings={settings}
            onStartPreview={handleStartPreview}
          />
        ) : loading ? (
          <div className="card">
            <p style={{ margin: 0, color: 'var(--ink-muted)' }}>Loading your wordbook…</p>
          </div>
        ) : inSession ? (
          <div className="practice-shell">
            <div className="practice-topbar">
              <button type="button" className="btn btn-sm" onClick={exitSession}>
                ← End session
              </button>
              <div
                className="progress-track"
                role="progressbar"
                aria-valuenow={progressPct}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label="Session progress"
              >
                <div className="progress-fill" style={{ width: `${progressPct}%` }} />
              </div>
              <span className="practice-counter">
                {sessionDone
                  ? `${sessionCards.length} / ${sessionCards.length}`
                  : `${sessionIndex + 1} / ${sessionCards.length}`}
              </span>
              {!sessionDone && currentCard ? (
                <button
                  type="button"
                  className="icon-btn flag-icon-btn"
                  onClick={handleFlagCurrentCard}
                  aria-label="Flag word as needing a fix and skip"
                  title="Flag word & skip"
                >
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" />
                    <line x1="4" y1="22" x2="4" y2="15" />
                  </svg>
                </button>
              ) : null}
            </div>

            {sessionDone ? (
              <SessionSummary
                results={sessionResults}
                onPracticeAgain={() => startSession(lastSessionConfig)}
                onPracticeTricky={() =>
                  startSession({ ...lastSessionConfig, trickyOnly: true })
                }
                onBackHome={exitSession}
              />
            ) : currentCard ? (
              settings.introduceNewWordsFirst &&
              isBrandNewWord(currentCard.word) &&
              !introducedWordIds.has(currentCard.word.id) ? (
                <NewWordIntroCard
                  key={`intro-${currentCard.word.id}-${sessionIndex}`}
                  word={currentCard.word}
                  mode={currentCard.mode}
                  settings={settings}
                  onReady={() =>
                    setIntroducedWordIds((prev) => {
                      const next = new Set(prev);
                      next.add(currentCard.word.id);
                      return next;
                    })
                  }
                />
              ) : currentCard.mode === 'spelling' ? (
                <SpellingPractice
                  key={`${currentCard.word.id}-${sessionIndex}`}
                  word={currentCard.word}
                  settings={settings}
                  onComplete={(outcome, detail) => void handleCardComplete(outcome, detail)}
                />
              ) : currentCard.mode === 'meaning' ? (
                <MeaningPractice
                  key={`${currentCard.word.id}-${sessionIndex}`}
                  word={currentCard.word}
                  allWords={words}
                  settings={settings}
                  onComplete={(outcome, detail) => void handleCardComplete(outcome, detail)}
                />
              ) : currentCard.mode === 'cloze_choice' ? (
                <ClozeChoicePractice
                  key={`${currentCard.word.id}-${sessionIndex}`}
                  word={currentCard.word}
                  allWords={words}
                  settings={settings}
                  onComplete={(outcome, detail) => void handleCardComplete(outcome, detail)}
                />
              ) : currentCard.mode === 'cloze_spelling' ? (
                <ClozeSpellingPractice
                  key={`${currentCard.word.id}-${sessionIndex}`}
                  word={currentCard.word}
                  settings={settings}
                  onComplete={(outcome, detail) => void handleCardComplete(outcome, detail)}
                />
              ) : currentCard.mode === 'synonym_antonym' ? (
                <SynonymAntonymPractice
                  key={`${currentCard.word.id}-${sessionIndex}`}
                  word={currentCard.word}
                  allWords={words}
                  settings={settings}
                  onComplete={(outcome, detail) => void handleCardComplete(outcome, detail)}
                />
              ) : (
                <ExplainPractice
                  key={`${currentCard.word.id}-${sessionIndex}`}
                  word={currentCard.word}
                  settings={settings}
                  onOpenSettings={() => setSettingsOpen(true)}
                  onComplete={(outcome, detail) => void handleCardComplete(outcome, detail)}
                />
              )
            ) : null}
          </div>
        ) : activeTab === 'words' ? (
          <WordLibrary
            words={words}
            settings={settings}
            onAddWordClick={() => {
              setEditingWord(null);
              setPrepopulatedCommon(null);
              setEditorOpen(true);
            }}
            onReviewCommonWord={(match) => {
              setEditingWord(null);
              setPrepopulatedCommon(match);
              setEditorOpen(true);
            }}
            onBulkAddedByTag={(added, updated, tag, _skipped, previewOnly) => {
              if (added.length > 0 || updated.length > 0) {
                setWords((prev) => {
                  const updatedById = new Map(updated.map((w) => [w.id, w]));
                  const merged = prev.map((w) => updatedById.get(w.id) ?? w);
                  const existingIds = new Set(merged.map((w) => w.id));
                  const fresh = added.filter((w) => !existingIds.has(w.id));
                  return [...fresh, ...merged];
                });
              }
              setLiveStatus(
                previewOnly
                  ? `Preview only: ${added.length} added and ${updated.length} tagged from ${tag} (not saved).`
                  : `Added ${added.length} words and tagged ${updated.length} existing words from ${tag}.`
              );
            }}
            onQuickSaveWord={async (input) => {
              await handleSaveWord(input as ValidatedWordInput);
            }}
            onEditWord={(w) => {
              setEditingWord(w);
              setPrepopulatedCommon(null);
              setEditorOpen(true);
            }}
            onDeleteWord={handleDeleteWord}
            onUnflagWord={handleUnflagWord}
            onLoadStarterWords={handleLoadStarterWords}
          />
        ) : activeTab === 'stats' ? (
          userStats ? (
            <StatsView
              title={authUser ? `${authUser.username}’s Statistics` : 'Your Statistics'}
              subtitle={
                authUser?.readOnly
                  ? `Showing ${authUser.username}’s saved statistics (preview actions are not recorded).`
                  : 'Steady progress across Spelling, Meaning, and Explain Aloud.'
              }
              stats={userStats}
              dailyGoal={settings.dailyGoal}
            />
          ) : (
            <div className="card">
              <p className="field-hint" style={{ margin: 0 }}>
                Loading statistics…
              </p>
            </div>
          )
        ) : (
          <HomeDashboard
            words={words}
            settings={settings}
            userStats={userStats}
            onStartSession={startSession}
            onQuickAddWord={() => {
              setEditingWord(null);
              setPrepopulatedCommon(null);
              setEditorOpen(true);
            }}
            onLoadStarterWords={() => void handleLoadStarterWords()}
          />
        )}
      </main>

      <WordEditorDialog
        open={editorOpen}
        editingWord={editingWord}
        prepopulatedCommon={prepopulatedCommon}
        settings={settings}
        onClose={() => {
          setEditorOpen(false);
          setEditingWord(null);
          setPrepopulatedCommon(null);
        }}
        onSave={handleSaveWord}
      />

      <SettingsDialog
        open={settingsOpen}
        settings={settings}
        authUser={authUser}
        onClose={() => setSettingsOpen(false)}
        onSave={handleSaveSettings}
      />
    </div>
  );
}
