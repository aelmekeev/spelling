import { useEffect, useMemo, useState } from 'react';
import {
  remoteBulkAddWordsByTag,
  remoteListCommonTags,
  remoteListCommonWordsByTag,
} from '../lib/storage/remoteApi.ts';
import type {
  AppSettings,
  CommonTagSummary,
  CommonWordEntry,
  WordEntry,
} from '../types/word.ts';
import { ModalDialog } from './ModalDialog.tsx';

interface AddByTagDialogProps {
  open: boolean;
  existingWords: WordEntry[];
  settings: AppSettings;
  onClose: () => void;
  onWordsAdded: (
    added: WordEntry[],
    updated: WordEntry[],
    tag: string,
    skippedCount: number,
    previewOnly?: boolean
  ) => void;
}

export function AddByTagDialog({
  open,
  existingWords,
  settings,
  onClose,
  onWordsAdded,
}: AddByTagDialogProps) {
  const [tags, setTags] = useState<CommonTagSummary[]>([]);
  const [loadingTags, setLoadingTags] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [previewWords, setPreviewWords] = useState<CommonWordEntry[]>([]);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const serverCfg = useMemo(() => ({ serverUrl: settings.serverUrl }), [settings.serverUrl]);
  const existingByLower = useMemo(
    () => new Map(existingWords.map((w) => [w.word.trim().toLowerCase(), w])),
    [existingWords]
  );

  useEffect(() => {
    if (!open) return;
    setSearch('');
    setSelectedTag(null);
    setPreviewWords([]);
    setError(null);
    setLoadingTags(true);
    remoteListCommonTags(serverCfg)
      .then((res) => setTags(res))
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not load shared tags.'))
      .finally(() => setLoadingTags(false));
  }, [open, serverCfg]);

  const filteredTags = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return tags;
    return tags.filter((t) => t.tag.toLowerCase().includes(q));
  }, [tags, search]);

  const handleSelectTag = async (tag: string) => {
    setSelectedTag(tag);
    setError(null);
    setLoadingPreview(true);
    try {
      const list = await remoteListCommonWordsByTag(serverCfg, tag);
      setPreviewWords(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load words for that tag.');
      setPreviewWords([]);
    } finally {
      setLoadingPreview(false);
    }
  };

  const { newCountForSelected, needsTagCountForSelected } = useMemo(() => {
    let newCnt = 0;
    let tagCnt = 0;
    const tagLower = (selectedTag ?? '').toLowerCase();
    for (const w of previewWords) {
      const owned = existingByLower.get(w.word.trim().toLowerCase());
      if (!owned) {
        newCnt += 1;
      } else if (tagLower && !owned.tags.some((t) => t.toLowerCase() === tagLower) && owned.tags.length < 8) {
        tagCnt += 1;
      }
    }
    return { newCountForSelected: newCnt, needsTagCountForSelected: tagCnt };
  }, [previewWords, existingByLower, selectedTag]);

  const handleConfirmAdd = async () => {
    if (!selectedTag) return;
    setAdding(true);
    setError(null);
    try {
      const res = await remoteBulkAddWordsByTag(serverCfg, selectedTag);
      onWordsAdded(
        res.words ?? [],
        res.updatedWords ?? [],
        selectedTag,
        res.skippedCount,
        res.previewOnly
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add words for that tag.');
    } finally {
      setAdding(false);
    }
  };

  const actionButtonLabel = (() => {
    if (adding) return 'Adding…';
    if (!selectedTag) return 'Select a tag';
    if (newCountForSelected > 0 && needsTagCountForSelected > 0) {
      return `Add ${newCountForSelected} new & tag ${needsTagCountForSelected} existing`;
    }
    if (newCountForSelected > 0) {
      return `Add ${newCountForSelected} new word${newCountForSelected === 1 ? '' : 's'}`;
    }
    if (needsTagCountForSelected > 0) {
      return `Add tag to ${needsTagCountForSelected} existing word${needsTagCountForSelected === 1 ? '' : 's'}`;
    }
    return 'All words already have this tag';
  })();

  return (
    <ModalDialog
      open={open}
      title="Add words by tag"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={
              !selectedTag ||
              adding ||
              loadingPreview ||
              (newCountForSelected === 0 && needsTagCountForSelected === 0)
            }
            onClick={() => void handleConfirmAdd()}
          >
            {actionButtonLabel}
          </button>
        </>
      }
    >
      {error ? (
        <div className="inline-banner inline-banner-error" role="alert">
          {error}
        </div>
      ) : null}

      <div className="field-group">
        <label htmlFor="add-tag-search" className="field-label">
          Search shared word lists / tags
        </label>
        <input
          id="add-tag-search"
          type="search"
          className="text-input"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search tags (e.g. Week 6, Synonyms)…"
          autoFocus
        />
      </div>

      {loadingTags ? (
        <p className="field-hint">Loading available tags…</p>
      ) : filteredTags.length === 0 ? (
        <p className="field-hint">
          {tags.length === 0
            ? 'No tagged word packs are in the shared database yet. Ask your Admin to add tagged words.'
            : `No tags match “${search}”.`}
        </p>
      ) : (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }} role="group" aria-label="Shared tags">
          {filteredTags.map((t) => {
            const newCount = Math.max(0, t.totalCount - t.alreadyInUserList);
            const active = selectedTag === t.tag;
            return (
              <button
                key={t.tag}
                type="button"
                className={`btn btn-sm ${active ? 'btn-primary' : ''}`}
                onClick={() => void handleSelectTag(t.tag)}
              >
                {t.tag} ({newCount > 0 ? `${newCount} new` : 'all added'} / {t.totalCount})
              </button>
            );
          })}
        </div>
      )}

      {selectedTag ? (
        <div className="card-subtle" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <strong>Words tagged “{selectedTag}”</strong>
            <span className="field-hint">
              {newCountForSelected} new
              {needsTagCountForSelected > 0 ? ` · ${needsTagCountForSelected} will gain tag` : ''}
            </span>
          </div>

          {loadingPreview ? (
            <p className="field-hint">Loading words…</p>
          ) : (
            <ul
              className="word-list"
              role="list"
              style={{ maxHeight: 240, overflowY: 'auto', gap: 6 }}
            >
              {previewWords.map((w) => {
                const owned = existingByLower.get(w.word.trim().toLowerCase());
                const alreadyHasTag =
                  owned &&
                  selectedTag &&
                  owned.tags.some((t) => t.toLowerCase() === selectedTag.toLowerCase());
                return (
                  <li
                    key={w.id}
                    className="word-row"
                    style={{ padding: '8px 12px', alignItems: 'center' }}
                  >
                    <div style={{ flex: 1, minWidth: 160 }}>
                      <strong style={{ fontFamily: 'var(--font-serif)' }}>{w.word}</strong>
                      {w.definition ? (
                        <div className="field-hint" style={{ marginTop: 2 }}>
                          {w.definition}
                        </div>
                      ) : null}
                    </div>
                    <span
                      className={`badge ${
                        !owned ? 'badge-mastered' : alreadyHasTag ? '' : 'badge-familiar'
                      }`}
                    >
                      {!owned ? 'New' : alreadyHasTag ? 'Already tagged' : 'Owned · will add tag'}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}
    </ModalDialog>
  );
}
