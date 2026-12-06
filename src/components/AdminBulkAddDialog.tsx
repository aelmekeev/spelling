import { useEffect, useMemo, useRef, useState } from 'react';
import aiLimits from '../../ai-limits.json';
import { sanitizePlainText } from '../../shared/validation.ts';
import { parseBulkWordsInput, runWithRetries } from '../lib/bulkImport.ts';
import { enrichWordWithAi, isAiAvailable } from '../lib/storage/adapter.ts';
import { remoteSaveCommonWord } from '../lib/storage/remoteApi.ts';
import type { AppSettings, CommonWordEntry } from '../types/word.ts';
import { ModalDialog } from './ModalDialog.tsx';

interface AdminBulkAddDialogProps {
  open: boolean;
  existingWords: CommonWordEntry[];
  settings: AppSettings;
  onClose: () => void;
  onWordUpserted: (word: CommonWordEntry) => void;
}

interface FailedWordItem {
  word: string;
  error: string;
}

export function AdminBulkAddDialog({
  open,
  existingWords,
  settings,
  onClose,
  onWordUpserted,
}: AdminBulkAddDialogProps) {
  const [wordsText, setWordsText] = useState('');
  const [tagInput, setTagInput] = useState('');
  const [running, setRunning] = useState(false);
  const [finished, setFinished] = useState(false);
  const [processed, setProcessed] = useState(0);
  const [total, setTotal] = useState(0);
  const [currentMessage, setCurrentMessage] = useState('');
  const [addedCount, setAddedCount] = useState(0);
  const [taggedExistingCount, setTaggedExistingCount] = useState(0);
  const [skippedCount, setSkippedCount] = useState(0);
  const [failedItems, setFailedItems] = useState<FailedWordItem[]>([]);
  const [copiedFailed, setCopiedFailed] = useState(false);

  const cancelRequestedRef = useRef(false);
  const aiReady = isAiAvailable(settings);
  const serverCfg = useMemo(() => ({ serverUrl: settings.serverUrl }), [settings.serverUrl]);

  // Unique existing tags across all common words for searchable selection
  const existingTags = useMemo(() => {
    const map = new Map<string, string>();
    for (const w of existingWords) {
      for (const t of w.tags ?? []) {
        const key = t.toLowerCase();
        if (!map.has(key)) map.set(key, t);
      }
    }
    return [...map.values()].sort((a, b) => a.localeCompare(b));
  }, [existingWords]);

  const matchingTags = useMemo(() => {
    const q = tagInput.trim().toLowerCase();
    if (!q) return existingTags.slice(0, 12);
    return existingTags.filter((t) => t.toLowerCase().includes(q)).slice(0, 12);
  }, [existingTags, tagInput]);

  const parsed = useMemo(() => parseBulkWordsInput(wordsText), [wordsText]);

  useEffect(() => {
    if (!open) return;
    setWordsText('');
    setTagInput('');
    setRunning(false);
    setFinished(false);
    setProcessed(0);
    setTotal(0);
    setCurrentMessage('');
    setAddedCount(0);
    setTaggedExistingCount(0);
    setSkippedCount(0);
    setFailedItems([]);
    setCopiedFailed(false);
    cancelRequestedRef.current = false;
  }, [open]);

  const runBulk = async (wordList: string[]) => {
    if (wordList.length === 0) return;

    const cleanTag = sanitizePlainText(tagInput, 32);
    const existingByLower = new Map<string, CommonWordEntry>();
    for (const w of existingWords) {
      existingByLower.set(w.word.trim().toLowerCase(), w);
    }

    cancelRequestedRef.current = false;
    setRunning(true);
    setFinished(false);
    setProcessed(0);
    setTotal(wordList.length);
    setAddedCount(0);
    setTaggedExistingCount(0);
    setSkippedCount(0);
    setFailedItems([]);
    setCopiedFailed(false);

    let added = 0;
    let taggedExisting = 0;
    let skipped = 0;
    const failures: FailedWordItem[] = [];

    for (let i = 0; i < wordList.length; i += 1) {
      if (cancelRequestedRef.current) {
        setCurrentMessage(`Stopped early after ${i} of ${wordList.length} words.`);
        break;
      }

      const word = wordList[i];
      const existing = existingByLower.get(word.toLowerCase());

      try {
        if (existing) {
          const alreadyHasTag =
            !cleanTag ||
            existing.tags.some((t) => t.toLowerCase() === cleanTag.toLowerCase());
          if (alreadyHasTag) {
            setCurrentMessage(`“${word}” is already in the common database — skipping.`);
            skipped += 1;
            setSkippedCount(skipped);
          } else {
            setCurrentMessage(`Adding tag “${cleanTag}” to existing word “${word}”…`);
            const updatedTags = [...existing.tags, cleanTag];
            const saved = await runWithRetries(
              async () =>
                remoteSaveCommonWord(
                  serverCfg,
                  {
                    word: existing.word,
                    partOfSpeech: existing.partOfSpeech,
                    syllables: existing.syllables,
                    definition: existing.definition,
                    definitions: existing.definitions,
                    exampleSentences: existing.exampleSentences,
                    distractors: existing.distractors,
                    synonyms: existing.synonyms,
                    antonyms: existing.antonyms,
                    spellingTip: existing.spellingTip,
                    tags: updatedTags,
                  },
                  existing.id
                ),
              2,
              800
            );
            existingByLower.set(word.toLowerCase(), saved);
            onWordUpserted(saved);
            taggedExisting += 1;
            setTaggedExistingCount(taggedExisting);
          }
        } else {
          const saved = await runWithRetries(
            async (attempt, maxAttempts) => {
              setCurrentMessage(
                attempt === 1
                  ? `Generating “${word}” with Gemini…`
                  : `Retrying “${word}” (attempt ${attempt} of ${maxAttempts})…`
              );
              const enriched = await enrichWordWithAi(settings, word);
              return remoteSaveCommonWord(serverCfg, {
                ...enriched,
                tags: cleanTag ? [cleanTag] : [],
              });
            },
            2,
            1000
          );
          existingByLower.set(word.toLowerCase(), saved);
          onWordUpserted(saved);
          added += 1;
          setAddedCount(added);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to process word.';
        failures.push({ word, error: msg });
        setFailedItems([...failures]);
      }

      setProcessed(i + 1);
    }

    setRunning(false);
    setFinished(true);
    if (!cancelRequestedRef.current) {
      setCurrentMessage('Bulk import finished.');
    }
  };

  const progressPct = total > 0 ? Math.round((processed / total) * 100) : 0;

  return (
    <ModalDialog
      open={open}
      title="Bulk add words to common database"
      onClose={() => {
        if (!running) onClose();
      }}
      lightDismiss={false}
      footer={
        running ? (
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => {
              cancelRequestedRef.current = true;
            }}
          >
            Stop after current word
          </button>
        ) : (
          <>
            <button type="button" className="btn" onClick={onClose}>
              Close
            </button>
            {finished && failedItems.length > 0 ? (
              <button
                type="button"
                className="btn btn-soft"
                onClick={() => void runBulk(failedItems.map((f) => f.word))}
              >
                Retry {failedItems.length} failed
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-primary"
              disabled={!aiReady || parsed.valid.length === 0}
              onClick={() => void runBulk(parsed.valid)}
            >
              Populate &amp; add {parsed.valid.length > 0 ? `${parsed.valid.length} words` : ''}
            </button>
          </>
        )
      }
    >
      {!aiReady ? (
        <div className="inline-banner inline-banner-error" role="alert">
          Gemini AI is not configured on the server. Set GEMINI_API_KEY first to auto-populate
          words in bulk.
        </div>
      ) : null}

      <div className="field-group">
        <label htmlFor="bulk-tag-input" className="field-label">
          Tag for this batch (type a new tag or search existing tags)
        </label>
        <input
          id="bulk-tag-input"
          type="text"
          className="text-input"
          value={tagInput}
          onChange={(e) => setTagInput(e.target.value)}
          placeholder="e.g. Week 6, Bond 11+ Pack 1"
          maxLength={32}
          disabled={running}
        />
        {matchingTags.length > 0 && !running ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }} role="group" aria-label="Existing tags">
            {matchingTags.map((t) => (
              <button
                key={t}
                type="button"
                className={`btn btn-sm ${tagInput.trim().toLowerCase() === t.toLowerCase() ? 'btn-primary' : ''}`}
                style={{ minHeight: 30, padding: '3px 10px', fontSize: '0.82rem' }}
                onClick={() => setTagInput(t)}
              >
                {t}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div className="field-group">
        <label htmlFor="bulk-words-input" className="field-label">
          Words (comma-separated or one per line)
        </label>
        <textarea
          id="bulk-words-input"
          className="textarea-input"
          style={{ minHeight: 140 }}
          value={wordsText}
          onChange={(e) => setWordsText(e.target.value)}
          placeholder={'benevolent, ephemeral, meticulous\nreproach\nresilient'}
          disabled={running}
        />
        <p className="field-hint">
          {parsed.valid.length} valid unique word{parsed.valid.length === 1 ? '' : 's'} ready.
          Words already in the common database will reuse their existing entry (and gain this tag
          without calling Gemini). Failed words are automatically retried up to 2 times.
        </p>
      </div>

      {parsed.invalid.length > 0 ? (
        <div className="inline-banner inline-banner-warn">
          <strong>Skipped invalid entries:</strong>{' '}
          {parsed.invalid.map((item) => `“${item.raw}”`).join(', ')}
        </div>
      ) : null}

      {(parsed.valid.length > aiLimits.maxRequestsPerBurstWindow ||
        parsed.valid.length > aiLimits.perDay.enrichRequests) &&
      !running &&
      !finished ? (
        <div className="inline-banner inline-banner-info">
          Note: <code>ai-limits.json</code> currently caps short-term bursts at{' '}
          {aiLimits.maxRequestsPerBurstWindow} requests per {aiLimits.burstWindowMinutes} minutes
          and {aiLimits.perDay.enrichRequests} auto-fills/day. Raise those limits in{' '}
          <code>ai-limits.json</code> (and restart/redeploy) before importing a larger list.
        </div>
      ) : null}

      {running || finished ? (
        <div className="card-subtle" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
            <strong>{running ? 'Importing words…' : 'Import summary'}</strong>
            <span style={{ fontWeight: 700, fontFamily: 'var(--font-mono)' }}>
              {progressPct}% ({processed}/{total})
            </span>
          </div>

          <div
            className="progress-track"
            role="progressbar"
            aria-valuenow={progressPct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Bulk import progress"
          >
            <div className="progress-fill" style={{ width: `${progressPct}%` }} />
          </div>

          {currentMessage ? <p className="field-hint">{currentMessage}</p> : null}

          <div className="word-row-badges">
            <span className="badge badge-mastered">Added: {addedCount}</span>
            {taggedExistingCount > 0 ? (
              <span className="badge badge-familiar">Tagged existing: {taggedExistingCount}</span>
            ) : null}
            {skippedCount > 0 ? <span className="badge">Already existed: {skippedCount}</span> : null}
            {failedItems.length > 0 ? (
              <span className="badge badge-learning">Failed: {failedItems.length}</span>
            ) : null}
          </div>
        </div>
      ) : null}

      {finished && failedItems.length > 0 ? (
        <div className="inline-banner inline-banner-error" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <strong>Words that failed after 2 retries ({failedItems.length}):</strong>
            <button
              type="button"
              className="btn btn-sm"
              onClick={async (e) => {
                const text = failedItems.map((f) => f.word).join('\n');
                let copied = false;
                if (navigator.clipboard?.writeText && window.isSecureContext) {
                  try {
                    await navigator.clipboard.writeText(text);
                    copied = true;
                  } catch {
                    // Fall through to execCommand fallback
                  }
                }
                if (!copied) {
                  // Append inside the open <dialog> (document.body is inert while showModal() is active)
                  const host = e.currentTarget.closest('dialog') ?? document.body;
                  const ta = document.createElement('textarea');
                  ta.value = text;
                  ta.setAttribute('readonly', '');
                  ta.style.position = 'fixed';
                  ta.style.opacity = '0';
                  ta.style.pointerEvents = 'none';
                  host.appendChild(ta);
                  ta.focus();
                  ta.select();
                  ta.setSelectionRange(0, text.length);
                  try {
                    copied = document.execCommand('copy');
                  } catch {
                    copied = false;
                  }
                  host.removeChild(ta);
                }
                if (copied) {
                  setCopiedFailed(true);
                  window.setTimeout(() => setCopiedFailed(false), 2500);
                }
              }}
            >
              {copiedFailed ? 'Copied' : 'Copy failed words'}
            </button>
          </div>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {failedItems.map((f) => (
              <li key={f.word}>
                <strong>{f.word}</strong>: {f.error}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </ModalDialog>
  );
}
