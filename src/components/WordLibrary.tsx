import { useEffect, useMemo, useRef, useState } from 'react';
import { validateWordPayload, validateWordText } from '../../shared/validation.ts';
import { prewarmWordListAudio, speakText, type PrewarmProgress } from '../lib/audio.ts';
import { stripDiacritics } from '../lib/diff.ts';
import { getTrackMasteryLabel, type MasteryLabel } from '../lib/spacedRepetition.ts';
import { enrichWordWithAi, isAiAvailable, lookupCommonWord } from '../lib/storage/adapter.ts';
import type { AppSettings, CommonWordEntry, WordEntry } from '../types/word.ts';
import { AddByTagDialog } from './AddByTagDialog.tsx';
import { ModalDialog } from './ModalDialog.tsx';

const PAGE_SIZE = 100;
const MASTERY_LEVELS: MasteryLabel[] = ['New', 'Learning', 'Familiar', 'Mastered'];

type ProgressFilter =
  | '__all__'
  | `spelling:${MasteryLabel}`
  | `meaning:${MasteryLabel}`;

interface WordLibraryProps {
  words: WordEntry[];
  settings: AppSettings;
  onAddWordClick: () => void;
  onReviewCommonWord: (match: CommonWordEntry) => void;
  onBulkAddedByTag: (
    added: WordEntry[],
    updated: WordEntry[],
    tag: string,
    skippedCount: number,
    previewOnly?: boolean
  ) => void;
  onQuickSaveWord: (input: Parameters<typeof validateWordPayload>[0]) => Promise<void>;
  onEditWord: (word: WordEntry) => void;
  onDeleteWord: (id: string) => Promise<void>;
  onUnflagWord: (word: WordEntry) => Promise<void>;
  onLoadStarterWords: () => Promise<void>;
}

export function WordLibrary({
  words,
  settings,
  onAddWordClick,
  onReviewCommonWord,
  onBulkAddedByTag,
  onQuickSaveWord,
  onEditWord,
  onDeleteWord,
  onUnflagWord,
  onLoadStarterWords,
}: WordLibraryProps) {
  const [quickWord, setQuickWord] = useState('');
  const [quickBusy, setQuickBusy] = useState(false);
  const [quickError, setQuickError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [tagFilter, setTagFilter] = useState('__all__');
  const [progressFilter, setProgressFilter] = useState<ProgressFilter>('__all__');
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [deleteTarget, setDeleteTarget] = useState<WordEntry | null>(null);
  const [addByTagOpen, setAddByTagOpen] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [audioWarming, setAudioWarming] = useState<PrewarmProgress | null>(null);
  const audioWarmAbortRef = useRef<AbortController | null>(null);
  const listTopRef = useRef<HTMLDivElement | null>(null);

  const aiReady = isAiAvailable(settings);
  const canPrewarmAudio = settings.ttsProvider === 'gemini-with-fallback' && aiReady;

  useEffect(() => {
    return () => {
      audioWarmAbortRef.current?.abort();
    };
  }, []);
  const flaggedCount = useMemo(() => words.filter((w) => w.flagged).length, [words]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const w of words) {
      for (const t of w.tags) set.add(t);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [words]);

  const filtered = useMemo(() => {
    const q = stripDiacritics(search.trim()).toLowerCase();
    return words.filter((w) => {
      if (flaggedOnly && !w.flagged) {
        return false;
      }
      if (tagFilter !== '__all__' && !w.tags.some((t) => t === tagFilter)) {
        return false;
      }
      if (progressFilter !== '__all__') {
        const [track, level] = progressFilter.split(':') as ['spelling' | 'meaning', MasteryLabel];
        const current = getTrackMasteryLabel(
          track === 'spelling' ? w.progress.spelling : w.progress.meaning
        );
        if (current !== level) return false;
      }
      if (!q) return true;
      return (
        stripDiacritics(w.word).toLowerCase().includes(q) ||
        stripDiacritics(w.definition).toLowerCase().includes(q) ||
        (w.definitions ?? []).some((d) => stripDiacritics(d).toLowerCase().includes(q)) ||
        w.tags.some((t) => stripDiacritics(t).toLowerCase().includes(q))
      );
    });
  }, [words, search, tagFilter, progressFilter, flaggedOnly]);

  useEffect(() => {
    setPage(1);
  }, [search, tagFilter, progressFilter, flaggedOnly]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageStart = (currentPage - 1) * PAGE_SIZE;
  const pageEnd = Math.min(pageStart + PAGE_SIZE, filtered.length);
  const visibleWords = useMemo(
    () => filtered.slice(pageStart, pageEnd),
    [filtered, pageStart, pageEnd]
  );

  const goToPage = (nextPage: number) => {
    const clamped = Math.max(1, Math.min(totalPages, nextPage));
    setPage(clamped);
    listTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleQuickAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setQuickError(null);
    const checked = validateWordText(quickWord);
    if (!checked.ok) {
      setQuickError(checked.error);
      return;
    }
    if (words.some((w) => w.word.toLowerCase() === checked.value.toLowerCase())) {
      setQuickError(`"${checked.value}" is already in your word list.`);
      return;
    }

    setQuickBusy(true);
    try {
      // Check shared common database first — if found, open pre-populated approval dialog
      if (settings.backendMode === 'remote-server') {
        const existingCommon = await lookupCommonWord(settings, checked.value);
        if (existingCommon) {
          setQuickWord('');
          onReviewCommonWord(existingCommon);
          return;
        }
      }

      if (aiReady) {
        const enriched = await enrichWordWithAi(settings, checked.value);
        await onQuickSaveWord({
          ...enriched,
          tags: tagFilter !== '__all__' ? [tagFilter] : [],
        });
      } else {
        await onQuickSaveWord({
          word: checked.value,
          partOfSpeech: 'other',
          syllables: '',
          definition: '',
          definitions: [],
          exampleSentences: [],
          distractors: [],
          synonyms: [],
          antonyms: [],
          spellingTip: '',
          tags: tagFilter !== '__all__' ? [tagFilter] : [],
        });
      }
      setQuickWord('');
    } catch (err) {
      setQuickError(err instanceof Error ? err.message : 'Could not add word.');
    } finally {
      setQuickBusy(false);
    }
  };

  const handleDownloadAudio = async () => {
    if (audioWarming) {
      audioWarmAbortRef.current?.abort();
      return;
    }
    if (!canPrewarmAudio || filtered.length === 0) return;

    const controller = new AbortController();
    audioWarmAbortRef.current = controller;
    setStatusMessage(null);
    setAudioWarming({
      completed: 0,
      total: filtered.length,
      downloaded: 0,
      alreadyCached: 0,
      failed: 0,
    });

    try {
      const result = await prewarmWordListAudio(
        filtered.map((w) => ({ word: w.word, audioVersion: w.audioVersion })),
        settings,
        {
          signal: controller.signal,
          onProgress: (p) => setAudioWarming(p),
        }
      );

      const parts: string[] = [];
      if (result.downloaded > 0) {
        parts.push(`${result.downloaded} downloaded`);
      }
      if (result.alreadyCached > 0) {
        parts.push(`${result.alreadyCached} already cached`);
      }
      if (result.failed > 0 && !result.stoppedReason) {
        parts.push(`${result.failed} skipped`);
      }
      const summary = parts.length > 0 ? parts.join(', ') : 'no new clips needed';
      if (result.stoppedReason === 'cancelled') {
        setStatusMessage(`Audio download cancelled (${summary}).`);
      } else if (result.stoppedReason) {
        setStatusMessage(`Audio download paused (${summary}): ${result.stoppedReason}`);
      } else {
        setStatusMessage(`Word audio ready on this device (${summary}).`);
      }
    } finally {
      audioWarmAbortRef.current = null;
      setAudioWarming(null);
    }
  };

  const handleExport = () => {
    const payload = JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), words }, null, 2);
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `wordbook-11plus-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const badgeClassFor = (label: string) =>
    label === 'Mastered'
      ? 'badge-mastered'
      : label === 'Familiar'
        ? 'badge-familiar'
        : label === 'Learning'
          ? 'badge-learning'
          : '';

  return (
    <div className="dashboard-stack">
      <h1 id="main-heading" className="visually-hidden" tabIndex={-1}>
        Words
      </h1>

      <div className="toolbar">
        <div className="toolbar-group">
          <button type="button" className="btn" onClick={onAddWordClick}>
            Advanced add
          </button>
          {settings.backendMode === 'remote-server' ? (
            <button
              type="button"
              className="btn"
              onClick={() => setAddByTagOpen(true)}
            >
              Bulk add
            </button>
          ) : null}
        </div>
        <div className="toolbar-group">
          {canPrewarmAudio ? (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void handleDownloadAudio()}
              disabled={!audioWarming && filtered.length === 0}
              title={
                audioWarming
                  ? 'Cancel word audio download'
                  : `Pre-download word audio for ${filtered.length} matching word${filtered.length === 1 ? '' : 's'} on this device`
              }
            >
              {audioWarming
                ? `Cancel audio (${audioWarming.completed}/${audioWarming.total})`
                : 'Download audio'}
            </button>
          ) : null}
          <button type="button" className="btn btn-sm" onClick={handleExport} disabled={words.length === 0}>
            Export
          </button>
        </div>
      </div>

      {/* Fast one-by-one Quick Add form */}
      <form className="card" onSubmit={(e) => void handleQuickAdd(e)}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
          <div className="field-group" style={{ flex: 1, minWidth: 220 }}>
            <label htmlFor="quick-add-word" className="field-label">
              Quick add a single word
            </label>
            <input
              id="quick-add-word"
              type="text"
              className="text-input"
              value={quickWord}
              onChange={(e) => setQuickWord(e.target.value)}
              placeholder="e.g. meticulous, persevere, ephemeral"
              maxLength={64}
              disabled={quickBusy}
            />
          </div>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={quickBusy || !quickWord.trim()}
          >
            {quickBusy
              ? 'Generating card…'
              : aiReady
                ? 'Auto-fill & add'
                : 'Add word'}
          </button>
        </div>
        {quickError ? (
          <div className="inline-banner inline-banner-error" role="alert" style={{ marginTop: 10 }}>
            {quickError}
          </div>
        ) : null}
        {statusMessage ? (
          <div className="inline-banner inline-banner-info" style={{ marginTop: 10 }}>
            {statusMessage}
          </div>
        ) : null}
      </form>

      {/* Search & Filter */}
      <div className="toolbar" ref={listTopRef}>
        <div className="toolbar-group words-filter-group" style={{ flex: 1 }}>
          <label htmlFor="word-search" className="visually-hidden">
            Search words
          </label>
          <input
            id="word-search"
            type="search"
            className="text-input words-search-input"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search words or meanings…"
          />
          {allTags.length > 0 ? (
            <>
              <label htmlFor="word-tag-filter" className="visually-hidden">
                Filter by tag
              </label>
              <select
                id="word-tag-filter"
                className="select-input"
                style={{ width: 'auto' }}
                value={tagFilter}
                onChange={(e) => setTagFilter(e.target.value)}
              >
                <option value="__all__">All tags</option>
                {allTags.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </>
          ) : null}
          <label htmlFor="word-progress-filter" className="visually-hidden">
            Filter by progress
          </label>
          <select
            id="word-progress-filter"
            className="select-input"
            style={{ width: 'auto' }}
            value={progressFilter}
            onChange={(e) => setProgressFilter(e.target.value as ProgressFilter)}
          >
            <option value="__all__">All progress</option>
            <optgroup label="Spelling">
              {MASTERY_LEVELS.map((level) => (
                <option key={`spelling:${level}`} value={`spelling:${level}`}>
                  Spelling: {level}
                </option>
              ))}
            </optgroup>
            <optgroup label="Meaning">
              {MASTERY_LEVELS.map((level) => (
                <option key={`meaning:${level}`} value={`meaning:${level}`}>
                  Meaning: {level}
                </option>
              ))}
            </optgroup>
          </select>
          {flaggedCount > 0 || flaggedOnly ? (
            <button
              type="button"
              className={`btn btn-sm ${flaggedOnly ? 'btn-primary' : 'btn-warn-soft'}`}
              aria-pressed={flaggedOnly}
              onClick={() => setFlaggedOnly((v) => !v)}
            >
              Flagged ({flaggedCount})
            </button>
          ) : null}
        </div>
        <span className="field-hint">
          {filtered.length === 0
            ? `Showing 0 of ${words.length}`
            : totalPages > 1
              ? filtered.length === words.length
                ? `Showing ${pageStart + 1}–${pageEnd} of ${words.length}`
                : `Showing ${pageStart + 1}–${pageEnd} of ${filtered.length} (${words.length} total)`
              : `Showing ${filtered.length} of ${words.length}`}
        </span>
      </div>

      {words.length === 0 ? (
        <div className="card">
          <p style={{ marginTop: 0 }}>No words yet. Add one above or load the 6 starter 11+ words.</p>
          <button type="button" className="btn btn-soft" onClick={() => void onLoadStarterWords()}>
            Load 6 starter 11+ words
          </button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="card">
          <p style={{ margin: 0, color: 'var(--ink-muted)' }}>
            {flaggedOnly && flaggedCount === 0
              ? 'No flagged words — everything looks clean!'
              : search.trim()
                ? `No words match “${search.trim()}” with the current filters.`
                : 'No words match the current filters.'}
          </p>
          {flaggedOnly ? (
            <button
              type="button"
              className="btn btn-sm"
              style={{ marginTop: 10 }}
              onClick={() => setFlaggedOnly(false)}
            >
              Show all words
            </button>
          ) : null}
        </div>
      ) : (
        <>
          <ul className="word-list" role="list">
            {visibleWords.map((w) => {
              const spLabel = getTrackMasteryLabel(w.progress.spelling);
              const mnLabel = getTrackMasteryLabel(w.progress.meaning);
              return (
                <li key={w.id} className={`word-row ${w.flagged ? 'word-row-flagged' : ''}`}>
                  <div className="word-row-main">
                    <div className="word-row-title">
                      <span className="word-row-word">{w.word}</span>
                      {w.partOfSpeech !== 'other' ? (
                        <span className="field-hint">{w.partOfSpeech}</span>
                      ) : null}
                      {w.syllables ? <span className="field-hint">· {w.syllables}</span> : null}
                    </div>
                    <p className="word-row-def">
                      {w.definition || 'No definition yet — click Edit to add or auto-fill.'}
                    </p>
                    <div className="word-row-badges">
                      {w.flagged ? <span className="badge badge-flagged">Flagged</span> : null}
                      <span className={`badge ${badgeClassFor(spLabel)}`}>Spelling: {spLabel}</span>
                      <span className={`badge ${badgeClassFor(mnLabel)}`}>Meaning: {mnLabel}</span>
                      {w.distractors.length < 3 ? (
                        <span className="badge">Needs distractors</span>
                      ) : null}
                      {w.tags.map((t) => (
                        <span key={t} className="badge">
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
                      aria-label={`Say ${w.word}`}
                    >
                      Say
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => onEditWord(w)}
                      aria-label={`Edit ${w.word}`}
                    >
                      Edit
                    </button>
                    {w.flagged ? (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => void onUnflagWord(w)}
                        aria-label={`Clear flag on ${w.word}`}
                      >
                        Unflag
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      onClick={() => setDeleteTarget(w)}
                      aria-label={`Delete ${w.word}`}
                    >
                      Delete
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>

          {totalPages > 1 ? (
            <nav className="pagination-bar" aria-label="Word list pages">
              <button
                type="button"
                className="btn btn-sm"
                disabled={currentPage <= 1}
                onClick={() => goToPage(currentPage - 1)}
              >
                ← Previous
              </button>
              <span className="pagination-status">
                Page {currentPage} of {totalPages}
              </span>
              <button
                type="button"
                className="btn btn-sm"
                disabled={currentPage >= totalPages}
                onClick={() => goToPage(currentPage + 1)}
              >
                Next →
              </button>
            </nav>
          ) : null}
        </>
      )}

      <AddByTagDialog
        open={addByTagOpen}
        existingWords={words}
        settings={settings}
        onClose={() => setAddByTagOpen(false)}
        onWordsAdded={(added, updated, tag, skippedCount, previewOnly) => {
          onBulkAddedByTag(added, updated, tag, skippedCount, previewOnly);
          const parts: string[] = [];
          if (added.length > 0) {
            parts.push(`added ${added.length} new word${added.length === 1 ? '' : 's'}`);
          }
          if (updated.length > 0) {
            parts.push(
              `added tag “${tag}” to ${updated.length} existing word${updated.length === 1 ? '' : 's'}`
            );
          }
          if (skippedCount > 0) {
            parts.push(`${skippedCount} already tagged`);
          }
          const summary = parts.length > 0 ? parts.join(', ') : `all words from “${tag}” already in your list`;
          setStatusMessage(previewOnly ? `Preview only (not saved): ${summary}.` : `Updated from “${tag}”: ${summary}.`);
        }}
      />

      <ModalDialog
        open={deleteTarget !== null}
        title="Delete word?"
        onClose={() => setDeleteTarget(null)}
        footer={
          <>
            <button
              type="button"
              className="btn"
              autoFocus
              onClick={() => setDeleteTarget(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={async () => {
                if (!deleteTarget) return;
                await onDeleteWord(deleteTarget.id);
                setDeleteTarget(null);
              }}
            >
              Delete “{deleteTarget?.word}”
            </button>
          </>
        }
      >
        <p style={{ margin: 0 }}>
          Remove <strong>{deleteTarget?.word}</strong> and its practice history from your notebook?
        </p>
      </ModalDialog>
    </div>
  );
}
