import { useMemo, useRef, useState } from 'react';
import { validateWordPayload, validateWordText } from '../../shared/validation.ts';
import { speakText } from '../lib/audio.ts';
import { getTrackMasteryLabel } from '../lib/spacedRepetition.ts';
import { enrichWordWithAi, isAiAvailable, lookupCommonWord } from '../lib/storage/adapter.ts';
import type { AppSettings, CommonWordEntry, WordEntry } from '../types/word.ts';
import { AddByTagDialog } from './AddByTagDialog.tsx';
import { ModalDialog } from './ModalDialog.tsx';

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
  onImportWords: (words: WordEntry[]) => Promise<void>;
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
  onImportWords,
  onLoadStarterWords,
}: WordLibraryProps) {
  const [quickWord, setQuickWord] = useState('');
  const [quickBusy, setQuickBusy] = useState(false);
  const [quickError, setQuickError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [tagFilter, setTagFilter] = useState('__all__');
  const [deleteTarget, setDeleteTarget] = useState<WordEntry | null>(null);
  const [addByTagOpen, setAddByTagOpen] = useState(false);
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const aiReady = isAiAvailable(settings);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const w of words) {
      for (const t of w.tags) set.add(t);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [words]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return words.filter((w) => {
      if (tagFilter !== '__all__' && !w.tags.some((t) => t === tagFilter)) {
        return false;
      }
      if (!q) return true;
      return (
        w.word.toLowerCase().includes(q) ||
        w.definition.toLowerCase().includes(q) ||
        w.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [words, search, tagFilter]);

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

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setImportStatus('Import file is too large (max 2 MB).');
      return;
    }
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as { words?: unknown[] } | unknown[];
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.words) ? parsed.words : [];
      const valid: WordEntry[] = [];
      for (const item of list) {
        const check = validateWordPayload(item);
        if (check.ok) {
          const rec = item as Partial<WordEntry>;
          const now = new Date().toISOString();
          valid.push({
            id: rec.id && /^[a-zA-Z0-9_-]{4,64}$/.test(rec.id) ? rec.id : `w_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
            ...check.value,
            progress: rec.progress ?? {
              spelling: { box: 0, streak: 0, attempts: 0, correct: 0, nextReviewAt: now },
              meaning: { box: 0, streak: 0, attempts: 0, correct: 0, nextReviewAt: now },
              explain: { attempts: 0 },
            },
            createdAt: typeof rec.createdAt === 'string' ? rec.createdAt : now,
            updatedAt: now,
          });
        }
      }
      if (valid.length === 0) {
        setImportStatus('No valid words found in that JSON file.');
        return;
      }
      await onImportWords(valid);
      setImportStatus(`Imported ${valid.length} word${valid.length === 1 ? '' : 's'}.`);
    } catch {
      setImportStatus('Could not read that file. Please choose a valid Wordbook JSON backup.');
    }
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
      <div className="hero-row">
        <div>
          <h1 id="main-heading" className="page-title" tabIndex={-1}>
            Word List
          </h1>
          <p className="page-subtitle">
            Add words as you discover them. Every definition, sentence, and option is editable.
          </p>
        </div>
        <div className="toolbar-group">
          {settings.backendMode === 'remote-server' ? (
            <button
              type="button"
              className="btn btn-soft"
              onClick={() => setAddByTagOpen(true)}
            >
              Add by tag
            </button>
          ) : null}
          <button type="button" className="btn btn-primary" onClick={onAddWordClick}>
            + Add &amp; customise
          </button>
          <button type="button" className="btn btn-sm" onClick={handleExport} disabled={words.length === 0}>
            Export JSON
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => fileInputRef.current?.click()}
          >
            Import JSON
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            className="visually-hidden"
            onChange={(e) => void handleImportFile(e)}
            aria-label="Import words from JSON file"
          />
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
        <p className="field-hint" style={{ marginTop: 8 }}>
          {aiReady
            ? 'Gemini will automatically create a British 10yo-friendly meaning, example sentences, spelling tip, and 4 tricky choices.'
            : 'No Gemini key/server configured yet — word will be added blank so you can edit it, or connect Gemini in Settings for auto-fill.'}
        </p>
        {quickError ? (
          <div className="inline-banner inline-banner-error" role="alert" style={{ marginTop: 10 }}>
            {quickError}
          </div>
        ) : null}
        {importStatus ? (
          <div className="inline-banner inline-banner-info" style={{ marginTop: 10 }}>
            {importStatus}
          </div>
        ) : null}
      </form>

      {/* Search & Filter */}
      <div className="toolbar">
        <div className="toolbar-group" style={{ flex: 1 }}>
          <label htmlFor="word-search" className="visually-hidden">
            Search words
          </label>
          <input
            id="word-search"
            type="search"
            className="text-input"
            style={{ maxWidth: 320 }}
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
        </div>
        <span className="field-hint">
          Showing {filtered.length} of {words.length}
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
            No words match “{search}”.
          </p>
        </div>
      ) : (
        <ul className="word-list" role="list">
          {filtered.map((w) => {
            const spLabel = getTrackMasteryLabel(w.progress.spelling);
            const mnLabel = getTrackMasteryLabel(w.progress.meaning);
            return (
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
                    {w.definition || 'No definition yet — click Edit to add or auto-fill.'}
                  </p>
                  <div className="word-row-badges">
                    <span className={`badge ${badgeClassFor(spLabel)}`}>Spelling: {spLabel}</span>
                    <span className={`badge ${badgeClassFor(mnLabel)}`}>Meaning: {mnLabel}</span>
                    {(w.definitions?.length ?? 0) > 1 ? (
                      <span className="badge">{w.definitions.length} descriptions</span>
                    ) : null}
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
                    onClick={() => void speakText({ text: w.word, kind: 'word', settings })}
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
          setImportStatus(previewOnly ? `Preview only (not saved): ${summary}.` : `Updated from “${tag}”: ${summary}.`);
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
