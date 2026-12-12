import { useCallback, useEffect, useMemo, useState } from 'react';
import { validateFiveDigitPin } from '../../shared/auth.ts';
import { validateWordText, type ValidatedWordInput } from '../../shared/validation.ts';
import { regenerateTtsAudio, speakText } from '../lib/audio.ts';
import { enrichWordWithAi, isAiAvailable } from '../lib/storage/adapter.ts';
import {
  remoteAdminDeleteUser,
  remoteAdminGetUserStats,
  remoteAdminListUsers,
  remoteAdminResetUserPin,
  remoteAdminStartPreview,
  remoteDeleteCommonWord,
  remoteListCommonWords,
  remoteSaveCommonWord,
} from '../lib/storage/remoteApi.ts';
import type {
  AdminUserSummary,
  AppSettings,
  AuthUser,
  CommonWordEntry,
  UserStats,
} from '../types/word.ts';
import { AdminBulkAddDialog } from './AdminBulkAddDialog.tsx';
import { ModalDialog } from './ModalDialog.tsx';
import { StatsView } from './StatsView.tsx';
import { WordEditorDialog } from './WordEditorDialog.tsx';

export type AdminTab = 'users' | 'common';

interface AdminDashboardProps {
  activeTab: AdminTab;
  settings: AppSettings;
  onStartPreview: (token: string, previewUser: AuthUser) => void;
}

export function AdminDashboard({
  activeTab,
  settings,
  onStartPreview,
}: AdminDashboardProps) {
  const [users, setUsers] = useState<AdminUserSummary[]>([]);
  const [remainingSignups, setRemainingSignups] = useState<number>(3);
  const [maxSignups, setMaxSignups] = useState<number>(3);
  const [commonWords, setCommonWords] = useState<CommonWordEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // User inspection & recovery dialogs
  const [viewingUser, setViewingUser] = useState<{
    user: { id: string; username: string; createdAt: string; lastLoginAt?: string };
    stats: UserStats;
  } | null>(null);
  const [resetTarget, setResetTarget] = useState<AdminUserSummary | null>(null);
  const [newPin, setNewPin] = useState('');
  const [deleteUserTarget, setDeleteUserTarget] = useState<AdminUserSummary | null>(null);

  // Common words state
  const [search, setSearch] = useState('');
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [commonTagFilter, setCommonTagFilter] = useState('__all__');
  const [quickWord, setQuickWord] = useState('');
  const [quickBusy, setQuickBusy] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [editingCommon, setEditingCommon] = useState<CommonWordEntry | null>(null);
  const [deleteCommonTarget, setDeleteCommonTarget] = useState<CommonWordEntry | null>(null);
  const [regenAudioId, setRegenAudioId] = useState<string | null>(null);

  const serverCfg = useMemo(() => ({ serverUrl: settings.serverUrl }), [settings.serverUrl]);
  const aiReady = isAiAvailable(settings);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [userRes, wordsRes] = await Promise.all([
        remoteAdminListUsers(serverCfg),
        remoteListCommonWords(serverCfg),
      ]);
      setUsers(userRes.users);
      setRemainingSignups(userRes.remainingSignupsToday);
      setMaxSignups(userRes.maxNewUsersPerDay);
      setCommonWords(wordsRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load admin data.');
    } finally {
      setLoading(false);
    }
  }, [serverCfg]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const flaggedCount = useMemo(
    () => commonWords.filter((w) => w.flagged).length,
    [commonWords]
  );

  const commonTags = useMemo(() => {
    const map = new Map<string, string>();
    for (const w of commonWords) {
      for (const t of w.tags ?? []) {
        const key = t.toLowerCase();
        if (!map.has(key)) map.set(key, t);
      }
    }
    return [...map.values()].sort((a, b) => a.localeCompare(b));
  }, [commonWords]);

  const filteredCommon = useMemo(() => {
    const q = search.trim().toLowerCase();
    return commonWords.filter((w) => {
      if (flaggedOnly && !w.flagged) return false;
      if (
        commonTagFilter !== '__all__' &&
        !(w.tags ?? []).some((t) => t.toLowerCase() === commonTagFilter.toLowerCase())
      ) {
        return false;
      }
      if (!q) return true;
      return (
        w.word.toLowerCase().includes(q) ||
        w.definition.toLowerCase().includes(q) ||
        w.flagReason.toLowerCase().includes(q) ||
        (w.tags ?? []).some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [commonWords, search, flaggedOnly, commonTagFilter]);

  const handleOpenStats = async (u: AdminUserSummary) => {
    setError(null);
    try {
      const res = await remoteAdminGetUserStats(serverCfg, u.id);
      setViewingUser(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load user statistics.');
    }
  };

  const handlePreviewUser = async (u: AdminUserSummary) => {
    setError(null);
    try {
      const res = await remoteAdminStartPreview(serverCfg, u.id);
      onStartPreview(res.token, res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start preview mode.');
    }
  };

  const handleResetPin = async () => {
    if (!resetTarget) return;
    const check = validateFiveDigitPin(newPin);
    if (!check.ok) {
      setError(check.error);
      return;
    }
    setError(null);
    try {
      await remoteAdminResetUserPin(serverCfg, resetTarget.id, check.value);
      setStatusMsg(
        `Updated 5-digit PIN for ${resetTarget.username} and signed out existing devices.`
      );
      setResetTarget(null);
      setNewPin('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reset PIN.');
    }
  };

  const handleDeleteUser = async () => {
    if (!deleteUserTarget) return;
    setError(null);
    try {
      await remoteAdminDeleteUser(serverCfg, deleteUserTarget.id);
      setUsers((prev) => prev.filter((u) => u.id !== deleteUserTarget.id));
      setStatusMsg(`Deleted user "${deleteUserTarget.username}".`);
      setDeleteUserTarget(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete user.');
    }
  };

  const handleQuickAddCommon = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const check = validateWordText(quickWord);
    if (!check.ok) {
      setError(check.error);
      return;
    }
    setQuickBusy(true);
    try {
      let payload: ValidatedWordInput;
      if (aiReady) {
        const enriched = await enrichWordWithAi(settings, check.value);
        payload = { ...enriched, tags: [] };
      } else {
        payload = {
          word: check.value,
          partOfSpeech: 'other',
          syllables: '',
          definition: '',
          definitions: [],
          exampleSentences: [],
          distractors: [],
          synonyms: [],
          antonyms: [],
          spellingTip: '',
          tags: [],
        };
      }
      const saved = await remoteSaveCommonWord(serverCfg, payload);
      setCommonWords((prev) => [saved, ...prev]);
      setQuickWord('');
      setStatusMsg(`Added "${saved.word}" to the common word database.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add common word.');
    } finally {
      setQuickBusy(false);
    }
  };

  const handleSaveCommon = async (input: ValidatedWordInput, existingId?: string) => {
    const saved = await remoteSaveCommonWord(serverCfg, input, existingId);
    setCommonWords((prev) => {
      const idx = prev.findIndex((w) => w.id === saved.id);
      if (idx === -1) return [saved, ...prev];
      const next = [...prev];
      next[idx] = saved;
      return next;
    });
    setStatusMsg(
      existingId
        ? `Saved "${saved.word}", marked as Admin curated, and synced to student notebooks.`
        : `Added "${saved.word}" to the common word database.`
    );
  };

  const handleRegenerateWordAudio = async (w: CommonWordEntry) => {
    setError(null);
    setRegenAudioId(w.id);
    try {
      const { audioVersion } = await regenerateTtsAudio({
        text: w.word,
        kind: 'word',
        settings,
        commonWordId: w.id,
        currentAudioVersion: w.audioVersion,
      });
      setCommonWords((prev) =>
        prev.map((item) => (item.id === w.id ? { ...item, audioVersion } : item))
      );
      setStatusMsg(
        `Regenerated audio for "${w.word}" (v${audioVersion}) — purged Cloudflare R2 & queued refresh on student devices.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not regenerate audio.');
    } finally {
      setRegenAudioId(null);
    }
  };

  if (viewingUser) {
    return (
      <StatsView
        title={`Progress: ${viewingUser.user.username}`}
        subtitle={`Joined ${new Date(viewingUser.user.createdAt).toLocaleDateString('en-GB')}${
          viewingUser.user.lastLoginAt
            ? ` · Last sign-in ${new Date(viewingUser.user.lastLoginAt).toLocaleString('en-GB', {
                day: 'numeric',
                month: 'short',
                hour: '2-digit',
                minute: '2-digit',
              })}`
            : ''
        }`}
        stats={viewingUser.stats}
        onBack={() => setViewingUser(null)}
      />
    );
  }

  return (
    <div className="dashboard-stack">
      {error ? (
        <div className="inline-banner inline-banner-error" role="alert">
          {error}
        </div>
      ) : null}
      {statusMsg ? (
        <div className="inline-banner inline-banner-info" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>{statusMsg}</span>
          <button type="button" className="btn btn-sm" onClick={() => setStatusMsg(null)}>
            Dismiss
          </button>
        </div>
      ) : null}

      {activeTab === 'users' ? (
        <>
          <div className="hero-row">
            <div>
              <h1 id="main-heading" className="page-title" tabIndex={-1}>
                Users &amp; Progress
              </h1>
              <p className="page-subtitle">
                Inspect student statistics, reset forgotten PINs, or preview any account in
                read-only debug mode.
              </p>
            </div>
            <button type="button" className="btn btn-sm" onClick={() => void loadData()}>
              Refresh
            </button>
          </div>

          <div className="stats-strip">
            <div className="stat-tile">
              <div className="stat-value">{users.length}</div>
              <div className="stat-label">Registered users</div>
            </div>
            <div className="stat-tile">
              <div className="stat-value">{commonWords.length}</div>
              <div className="stat-label">Common DB words</div>
            </div>
            <div className="stat-tile">
              <div className="stat-value">{flaggedCount}</div>
              <div className="stat-label">Flagged for attention</div>
            </div>
            <div className="stat-tile">
              <div className="stat-value">
                {remainingSignups}/{maxSignups}
              </div>
              <div className="stat-label">New signups left today</div>
            </div>
          </div>

          {loading ? (
            <div className="card">
              <p className="field-hint" style={{ margin: 0 }}>
                Loading users…
              </p>
            </div>
          ) : users.length === 0 ? (
            <div className="card">
              <p style={{ margin: 0, color: 'var(--ink-muted)' }}>
                No student accounts have been created yet. Sign out and use “Create account” on a
                device to register a user with a 5-digit PIN.
              </p>
            </div>
          ) : (
            <ul className="word-list" role="list">
              {users.map((u) => (
                <li key={u.id} className="word-row">
                  <div className="word-row-main">
                    <div className="word-row-title">
                      <span className="word-row-word">{u.username}</span>
                      <span className="field-hint">
                        Joined {new Date(u.createdAt).toLocaleDateString('en-GB')}
                      </span>
                      {u.lastLoginAt ? (
                        <span className="field-hint">
                          · Last seen{' '}
                          {new Date(u.lastLoginAt).toLocaleDateString('en-GB', {
                            day: 'numeric',
                            month: 'short',
                          })}
                        </span>
                      ) : null}
                    </div>
                    <div className="word-row-badges" style={{ marginTop: 8 }}>
                      <span className="badge">{u.wordCount} words</span>
                      <span className="badge badge-mastered">
                        Spelling mastered: {u.spellingMastered}
                      </span>
                      <span className="badge badge-familiar">
                        Meaning mastered: {u.meaningMastered}
                      </span>
                      <span className="badge">{u.attempts7d} cards (7d)</span>
                    </div>
                  </div>
                  <div className="word-row-actions" style={{ flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() => void handleOpenStats(u)}
                    >
                      View stats
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-soft"
                      onClick={() => void handlePreviewUser(u)}
                    >
                      Preview as user
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setResetTarget(u);
                        setNewPin('');
                      }}
                    >
                      Reset PIN
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      onClick={() => setDeleteUserTarget(u)}
                    >
                      Delete
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <>
          <div className="hero-row">
            <div>
              <h1 id="main-heading" className="page-title" tabIndex={-1}>
                Common Word Database
              </h1>
              <p className="page-subtitle">
                Shared dictionary used to pre-populate new words for students. Review flagged words
                and curate definitions here.
              </p>
            </div>
            <div className="toolbar-group">
              <button
                type="button"
                className="btn btn-soft"
                onClick={() => setBulkOpen(true)}
              >
                Bulk add words
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setEditingCommon(null);
                  setEditorOpen(true);
                }}
              >
                + Add common word
              </button>
            </div>
          </div>

          <form className="card" onSubmit={(e) => void handleQuickAddCommon(e)}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
              <div className="field-group" style={{ flex: 1, minWidth: 220 }}>
                <label htmlFor="admin-quick-word" className="field-label">
                  Quick add to common database
                </label>
                <input
                  id="admin-quick-word"
                  type="text"
                  className="text-input"
                  value={quickWord}
                  onChange={(e) => setQuickWord(e.target.value)}
                  placeholder="e.g. benevolent, reproach, ephemeral"
                  maxLength={64}
                  disabled={quickBusy}
                />
              </div>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={quickBusy || !quickWord.trim()}
              >
                {quickBusy ? 'Generating…' : aiReady ? 'Auto-fill & add' : 'Add word'}
              </button>
            </div>
          </form>

          <div className="toolbar">
            <div className="toolbar-group" style={{ flex: 1 }}>
              <label htmlFor="common-search" className="visually-hidden">
                Search common words
              </label>
              <input
                id="common-search"
                type="search"
                className="text-input"
                style={{ maxWidth: 300 }}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search common words…"
              />
              <button
                type="button"
                className={`btn btn-sm ${!flaggedOnly ? 'btn-primary' : ''}`}
                onClick={() => setFlaggedOnly(false)}
              >
                All ({commonWords.length})
              </button>
              <button
                type="button"
                className={`btn btn-sm ${flaggedOnly ? 'btn-primary' : flaggedCount > 0 ? 'btn-soft' : ''}`}
                onClick={() => setFlaggedOnly(true)}
              >
                Flagged ({flaggedCount})
              </button>
              {commonTags.length > 0 ? (
                <>
                  <label htmlFor="admin-common-tag-filter" className="visually-hidden">
                    Filter common words by tag
                  </label>
                  <select
                    id="admin-common-tag-filter"
                    className="select-input"
                    style={{ width: 'auto' }}
                    value={commonTagFilter}
                    onChange={(e) => setCommonTagFilter(e.target.value)}
                  >
                    <option value="__all__">All tags</option>
                    {commonTags.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </>
              ) : null}
            </div>
          </div>

          {filteredCommon.length === 0 ? (
            <div className="card">
              <p className="field-hint" style={{ margin: 0 }}>
                {flaggedOnly
                  ? 'No words are currently flagged for attention.'
                  : 'No common words yet. Add your first curated 11+ word above.'}
              </p>
            </div>
          ) : (
            <ul className="word-list" role="list">
              {filteredCommon.map((w) => (
                <li key={w.id} className="word-row">
                  <div className="word-row-main">
                    <div className="word-row-title">
                      <span className="word-row-word">{w.word}</span>
                      {w.partOfSpeech !== 'other' ? (
                        <span className="field-hint">{w.partOfSpeech}</span>
                      ) : null}
                      {w.syllables ? <span className="field-hint">· {w.syllables}</span> : null}
                    </div>
                    <p className="word-row-def">
                      {w.definition || 'No definition yet.'}
                    </p>
                    {w.flagged ? (
                      <div
                        className="inline-banner inline-banner-warn"
                        style={{ marginBottom: 8, padding: '8px 12px' }}
                      >
                        <strong>Flagged by {w.flaggedBy || 'user'}:</strong>{' '}
                        {w.flagReason || 'Marked for admin attention'}
                      </div>
                    ) : null}
                    <div className="word-row-badges">
                      {w.curatedByAdmin ? (
                        <span className="badge badge-mastered">Admin curated</span>
                      ) : (
                        <span className="badge">Added by {w.createdBy}</span>
                      )}
                      {w.flagged ? <span className="badge badge-learning">Flagged</span> : null}
                      {(w.definitions?.length ?? 0) > 1 ? (
                        <span className="badge">{w.definitions.length} descriptions</span>
                      ) : null}
                      <span className="badge">{w.distractors.length} distractors</span>
                      {(w.tags ?? []).map((t) => (
                        <span key={t} className="badge badge-familiar">
                          {t}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="word-row-actions">
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        void speakText({
                          text: w.word,
                          kind: 'word',
                          settings,
                          audioVersion: w.audioVersion,
                        })
                      }
                    >
                      Say
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={regenAudioId !== null}
                      onClick={() => void handleRegenerateWordAudio(w)}
                      title="Purge cached audio in Cloudflare R2 & student devices and generate fresh pronunciation"
                    >
                      {regenAudioId === w.id ? 'Regenerating…' : 'Regen audio'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-soft"
                      onClick={() => {
                        setEditingCommon(w);
                        setEditorOpen(true);
                      }}
                    >
                      {w.flagged ? 'Review & fix' : 'Edit'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      onClick={() => setDeleteCommonTarget(w)}
                    >
                      Delete
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {/* Common word editor (reuses WordEditorDialog cleanly) */}
      <WordEditorDialog
        open={editorOpen}
        editingWord={
          editingCommon
            ? {
                ...editingCommon,
                tags: editingCommon.tags ?? [],
                progress: {
                  spelling: { box: 0, streak: 0, attempts: 0, correct: 0, nextReviewAt: editingCommon.createdAt },
                  meaning: { box: 0, streak: 0, attempts: 0, correct: 0, nextReviewAt: editingCommon.createdAt },
                  explain: { attempts: 0 },
                },
              }
            : null
        }
        commonMode
        settings={settings}
        onClose={() => {
          setEditorOpen(false);
          setEditingCommon(null);
        }}
        onSave={async (input) => {
          await handleSaveCommon(input, editingCommon?.id);
        }}
        onAudioRegenerated={(commonWordId, audioVersion) => {
          setCommonWords((prev) =>
            prev.map((item) => (item.id === commonWordId ? { ...item, audioVersion } : item))
          );
          setEditingCommon((prev) =>
            prev && prev.id === commonWordId ? { ...prev, audioVersion } : prev
          );
        }}
      />

      <AdminBulkAddDialog
        open={bulkOpen}
        existingWords={commonWords}
        settings={settings}
        onClose={() => setBulkOpen(false)}
        onWordUpserted={(saved) => {
          setCommonWords((prev) => {
            const idx = prev.findIndex((w) => w.id === saved.id);
            if (idx === -1) return [saved, ...prev];
            const next = [...prev];
            next[idx] = saved;
            return next;
          });
        }}
      />

      {/* Reset PIN dialog */}
      <ModalDialog
        open={resetTarget !== null}
        title={`Reset PIN for ${resetTarget?.username ?? ''}`}
        onClose={() => setResetTarget(null)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setResetTarget(null)}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void handleResetPin()}>
              Save new PIN
            </button>
          </>
        }
      >
        <div className="field-group">
          <label htmlFor="admin-reset-pin" className="field-label">
            New 5-digit PIN
          </label>
          <input
            id="admin-reset-pin"
            type="password"
            inputMode="numeric"
            maxLength={5}
            className="text-input"
            value={newPin}
            onChange={(e) => setNewPin(e.target.value)}
            placeholder="5 digits, e.g. 54321"
            autoFocus
          />
        </div>
      </ModalDialog>

      {/* Delete user confirmation */}
      <ModalDialog
        open={deleteUserTarget !== null}
        title="Delete user account?"
        onClose={() => setDeleteUserTarget(null)}
        footer={
          <>
            <button type="button" className="btn" autoFocus onClick={() => setDeleteUserTarget(null)}>
              Cancel
            </button>
            <button type="button" className="btn btn-danger" onClick={() => void handleDeleteUser()}>
              Delete “{deleteUserTarget?.username}”
            </button>
          </>
        }
      >
        <p style={{ margin: 0 }}>
          Permanently remove <strong>{deleteUserTarget?.username}</strong>, their personal word list,
          and their practice history? (Words contributed to the common database will remain.)
        </p>
      </ModalDialog>

      {/* Delete common word confirmation */}
      <ModalDialog
        open={deleteCommonTarget !== null}
        title="Delete common word?"
        onClose={() => setDeleteCommonTarget(null)}
        footer={
          <>
            <button type="button" className="btn" autoFocus onClick={() => setDeleteCommonTarget(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={async () => {
                if (!deleteCommonTarget) return;
                await remoteDeleteCommonWord(serverCfg, deleteCommonTarget.id);
                setCommonWords((prev) => prev.filter((w) => w.id !== deleteCommonTarget.id));
                setStatusMsg(`Deleted "${deleteCommonTarget.word}" from common database.`);
                setDeleteCommonTarget(null);
              }}
            >
              Delete “{deleteCommonTarget?.word}”
            </button>
          </>
        }
      >
        <p style={{ margin: 0 }}>
          Remove <strong>{deleteCommonTarget?.word}</strong> from the shared common word database?
          (Existing users’ personal copies will not be affected.)
        </p>
      </ModalDialog>
    </div>
  );
}
