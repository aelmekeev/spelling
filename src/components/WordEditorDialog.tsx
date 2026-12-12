import { useEffect, useState } from 'react';
import {
  PARTS_OF_SPEECH,
  validateWordPayload,
  validateWordText,
  type PartOfSpeech,
  type ValidatedWordInput,
} from '../../shared/validation.ts';
import { regenerateTtsAudio, speakText } from '../lib/audio.ts';
import {
  enrichWordWithAi,
  flagCommonWord,
  isAiAvailable,
  lookupCommonWord,
} from '../lib/storage/adapter.ts';
import type { AppSettings, CommonWordEntry, WordEntry } from '../types/word.ts';
import { ModalDialog } from './ModalDialog.tsx';

interface WordEditorDialogProps {
  open: boolean;
  editingWord: WordEntry | null;
  prepopulatedCommon?: CommonWordEntry | null;
  commonMode?: boolean;
  settings: AppSettings;
  onClose: () => void;
  onSave: (
    input: ValidatedWordInput & { commonWordId?: string },
    existing?: WordEntry
  ) => Promise<void>;
  onAudioRegenerated?: (commonWordId: string, audioVersion: number) => void;
}

export function WordEditorDialog({
  open,
  editingWord,
  prepopulatedCommon = null,
  commonMode = false,
  settings,
  onClose,
  onSave,
  onAudioRegenerated,
}: WordEditorDialogProps) {
  const [word, setWord] = useState('');
  const [contextNote, setContextNote] = useState('');
  const [partOfSpeech, setPartOfSpeech] = useState<PartOfSpeech>('other');
  const [syllables, setSyllables] = useState('');
  const [definitionsText, setDefinitionsText] = useState('');
  const [sentencesText, setSentencesText] = useState('');
  const [distractorsText, setDistractorsText] = useState('');
  const [synonymsText, setSynonymsText] = useState('');
  const [antonymsText, setAntonymsText] = useState('');
  const [spellingTip, setSpellingTip] = useState('');
  const [tagsText, setTagsText] = useState('');

  const [matchedCommon, setMatchedCommon] = useState<CommonWordEntry | null>(null);
  const [showFlagBox, setShowFlagBox] = useState(false);
  const [flagReason, setFlagReason] = useState('');
  const [flagDone, setFlagDone] = useState(false);
  const [flagBusy, setFlagBusy] = useState(false);

  const [aiBusy, setAiBusy] = useState(false);
  const [audioBusy, setAudioBusy] = useState<'word' | 'sentence' | null>(null);
  const [audioStatus, setAudioStatus] = useState<string | null>(null);
  const [lookupBusy, setLookupBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const aiReady = isAiAvailable(settings);
  const isRemote = settings.backendMode === 'remote-server';

  const applyCommonMatch = (match: CommonWordEntry) => {
    setMatchedCommon(match);
    setWord(match.word);
    setPartOfSpeech(match.partOfSpeech);
    setSyllables(match.syllables);
    const defs = match.definitions?.length
      ? match.definitions
      : match.definition
        ? [match.definition]
        : [];
    setDefinitionsText(defs.join('\n'));
    setSentencesText(match.exampleSentences.join('\n'));
    setDistractorsText(match.distractors.join('\n'));
    setSynonymsText(match.synonyms.join(', '));
    setAntonymsText(match.antonyms.join(', '));
    setSpellingTip(match.spellingTip);
  };

  useEffect(() => {
    if (!open) return;
    setError(null);
    setAudioStatus(null);
    setContextNote('');
    setShowFlagBox(false);
    setFlagReason('');
    setFlagDone(false);

    if (editingWord) {
      setMatchedCommon(null);
      setWord(editingWord.word);
      setPartOfSpeech(editingWord.partOfSpeech);
      setSyllables(editingWord.syllables);
      const defs = editingWord.definitions?.length
        ? editingWord.definitions
        : editingWord.definition
          ? [editingWord.definition]
          : [];
      setDefinitionsText(defs.join('\n'));
      setSentencesText(editingWord.exampleSentences.join('\n'));
      setDistractorsText(editingWord.distractors.join('\n'));
      setSynonymsText(editingWord.synonyms.join(', '));
      setAntonymsText(editingWord.antonyms.join(', '));
      setSpellingTip(editingWord.spellingTip);
      setTagsText(editingWord.tags.join(', '));
    } else if (prepopulatedCommon) {
      applyCommonMatch(prepopulatedCommon);
      setTagsText((prepopulatedCommon.tags ?? []).join(', '));
    } else {
      setMatchedCommon(null);
      setWord('');
      setPartOfSpeech('other');
      setSyllables('');
      setDefinitionsText('');
      setSentencesText('');
      setDistractorsText('');
      setSynonymsText('');
      setAntonymsText('');
      setSpellingTip('');
      setTagsText('');
    }
  }, [open, editingWord, prepopulatedCommon]);

  const handleLookupOrAutoFill = async (forceGemini = false) => {
    setError(null);
    const check = validateWordText(word);
    if (!check.ok) {
      setError(check.error);
      return;
    }

    // For normal users adding a word in shared-server mode, check Common DB first unless forcing Gemini regenerate
    if (!forceGemini && !commonMode && !editingWord && isRemote && !matchedCommon) {
      setLookupBusy(true);
      try {
        const found = await lookupCommonWord(settings, check.value);
        if (found) {
          applyCommonMatch(found);
          setLookupBusy(false);
          return;
        }
      } finally {
        setLookupBusy(false);
      }
    }

    setAiBusy(true);
    try {
      const data = await enrichWordWithAi(settings, check.value, contextNote);
      setWord(data.word);
      setPartOfSpeech(data.partOfSpeech);
      setSyllables(data.syllables);
      const defs = data.definitions?.length
        ? data.definitions
        : data.definition
          ? [data.definition]
          : [];
      setDefinitionsText(defs.join('\n'));
      setSentencesText(data.exampleSentences.join('\n'));
      setDistractorsText(data.distractors.join('\n'));
      setSynonymsText(data.synonyms.join(', '));
      setAntonymsText(data.antonyms.join(', '));
      setSpellingTip(data.spellingTip);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Auto-fill failed.');
    } finally {
      setAiBusy(false);
    }
  };

  const handleRegenerateAudio = async (kind: 'word' | 'sentence') => {
    if (!editingWord) return;
    setError(null);
    setAudioStatus(null);
    const sentences = sentencesText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    const targets = kind === 'word' ? [word.trim()].filter(Boolean) : sentences;
    if (targets.length === 0) {
      setError(kind === 'word' ? 'Enter a word first.' : 'No example sentences to regenerate.');
      return;
    }

    setAudioBusy(kind);
    try {
      let latestVersion = editingWord.audioVersion ?? 1;
      for (const text of targets) {
        const res = await regenerateTtsAudio({
          text,
          kind,
          settings,
          commonWordId: editingWord.id,
          currentAudioVersion: latestVersion,
        });
        latestVersion = res.audioVersion;
      }
      onAudioRegenerated?.(editingWord.id, latestVersion);
      setAudioStatus(
        kind === 'word'
          ? `Regenerated word audio (v${latestVersion}) and purged cached clips.`
          : `Regenerated ${targets.length} sentence clip${targets.length === 1 ? '' : 's'} (v${latestVersion}) and purged cached clips.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not regenerate audio.');
    } finally {
      setAudioBusy(null);
    }
  };

  const handleFlagCommon = async () => {
    if (!matchedCommon) return;
    setFlagBusy(true);
    setError(null);
    try {
      await flagCommonWord(
        settings,
        matchedCommon.id,
        flagReason.trim() || 'Definition or options look inaccurate'
      );
      setFlagDone(true);
      setShowFlagBox(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not flag word.');
    } finally {
      setFlagBusy(false);
    }
  };

  const handleSave = async () => {
    setError(null);
    const splitLines = (text: string) =>
      text
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
    const splitCommas = (text: string) =>
      text
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

    const definitions = splitLines(definitionsText);
    const candidate = {
      id: editingWord?.id,
      word,
      partOfSpeech,
      syllables,
      definition: definitions[0] ?? '',
      definitions,
      exampleSentences: splitLines(sentencesText),
      distractors: splitLines(distractorsText),
      synonyms: splitCommas(synonymsText),
      antonyms: splitCommas(antonymsText),
      spellingTip,
      tags: splitCommas(tagsText),
    };

    const checked = validateWordPayload(candidate);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }

    setSaving(true);
    try {
      await onSave(
        {
          ...checked.value,
          commonWordId: matchedCommon?.id,
        },
        editingWord ?? undefined
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save word.');
    } finally {
      setSaving(false);
    }
  };

  const dialogTitle = commonMode
    ? editingWord
      ? `Edit common word “${editingWord.word}”`
      : 'Add to common word database'
    : editingWord
      ? `Edit “${editingWord.word}”`
      : matchedCommon
        ? `Review & approve “${matchedCommon.word}”`
        : 'Add a new word';

  const saveLabel = saving
    ? 'Saving…'
    : commonMode
      ? editingWord
        ? 'Save & mark curated'
        : 'Add to common database'
      : matchedCommon && !editingWord
        ? 'Approve & add to my list'
        : 'Save word';

  return (
    <ModalDialog
      open={open}
      title={dialogTitle}
      onClose={onClose}
      lightDismiss={false}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={saving || aiBusy || lookupBusy}
            onClick={() => void handleSave()}
          >
            {saveLabel}
          </button>
        </>
      }
    >
      {error ? (
        <div className="inline-banner inline-banner-error" role="alert">
          {error}
        </div>
      ) : null}

      {editingWord?.flagged && !commonMode ? (
        <div className="inline-banner inline-banner-warn" role="status">
          This word was flagged for review. Saving your changes will clear the flag and include it
          in practice again.
        </div>
      ) : null}

      {matchedCommon && !commonMode ? (
        <div className="inline-banner inline-banner-info" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div>
            <strong>Pre-filled from the shared wordbook</strong> (
            {matchedCommon.curatedByAdmin
              ? 'Admin curated'
              : `added by ${matchedCommon.createdBy}`}
            ). Review the details below and click <strong>Approve &amp; add to my list</strong>.
          </div>

          {flagDone ? (
            <div style={{ color: 'var(--warn)', fontWeight: 600 }}>
              Flagged for Admin attention. You can regenerate fresh fields with Gemini below before
              saving to your personal list.
            </div>
          ) : (
            <div className="toolbar-group">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setShowFlagBox((v) => !v)}
              >
                {showFlagBox ? 'Cancel flag' : 'Flag for admin attention'}
              </button>
              {aiReady ? (
                <button
                  type="button"
                  className="btn btn-sm btn-soft"
                  disabled={aiBusy}
                  onClick={() => void handleLookupOrAutoFill(true)}
                >
                  {aiBusy ? 'Regenerating…' : 'Regenerate with Gemini'}
                </button>
              ) : null}
            </div>
          )}

          {showFlagBox ? (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <label htmlFor="flag-reason" className="visually-hidden">
                Reason for flagging
              </label>
              <input
                id="flag-reason"
                type="text"
                className="text-input"
                style={{ flex: 1, minWidth: 200 }}
                value={flagReason}
                onChange={(e) => setFlagReason(e.target.value)}
                placeholder="What looks wrong? (e.g. spelling, wrong meaning)"
                maxLength={160}
              />
              <button
                type="button"
                className="btn btn-sm btn-danger"
                disabled={flagBusy}
                onClick={() => void handleFlagCommon()}
              >
                {flagBusy ? 'Flagging…' : 'Send flag to Admin'}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="form-grid-2">
        <div className="field-group">
          <label htmlFor="ed-word" className="field-label">
            Word
          </label>
          <input
            id="ed-word"
            type="text"
            className="text-input"
            value={word}
            onChange={(e) => setWord(e.target.value)}
            placeholder="e.g. resilient"
            maxLength={64}
            autoFocus
            required
          />
        </div>

        <div className="field-group">
          <label htmlFor="ed-note" className="field-label">
            Optional context for AI
          </label>
          <input
            id="ed-note"
            type="text"
            className="text-input"
            value={contextNote}
            onChange={(e) => setContextNote(e.target.value)}
            placeholder='e.g. "verb meaning to leave"'
            maxLength={120}
          />
        </div>
      </div>

      <div className="toolbar-group">
        {!matchedCommon ? (
          <button
            type="button"
            className="btn btn-soft"
            disabled={(!aiReady && !isRemote) || aiBusy || lookupBusy || !word.trim()}
            onClick={() => void handleLookupOrAutoFill(false)}
          >
            {lookupBusy
              ? 'Checking shared wordbook…'
              : aiBusy
                ? 'Generating with Gemini…'
                : isRemote && !commonMode && !editingWord
                  ? 'Lookup or auto-fill'
                  : 'Auto-fill with Gemini'}
          </button>
        ) : null}
        {commonMode && editingWord && aiReady ? (
          <>
            <button
              type="button"
              className="btn btn-soft"
              disabled={aiBusy || audioBusy !== null || !word.trim()}
              onClick={() => void handleLookupOrAutoFill(true)}
            >
              {aiBusy ? 'Regenerating…' : 'Regenerate with Gemini'}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={audioBusy !== null || !word.trim()}
              onClick={() =>
                void speakText({
                  text: word.trim(),
                  kind: 'word',
                  settings,
                  audioVersion: editingWord.audioVersion,
                })
              }
            >
              Play word
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={aiBusy || audioBusy !== null || !word.trim()}
              onClick={() => void handleRegenerateAudio('word')}
            >
              {audioBusy === 'word' ? 'Regenerating audio…' : 'Regenerate word audio'}
            </button>
            {sentencesText.trim() ? (
              <button
                type="button"
                className="btn btn-sm"
                disabled={aiBusy || audioBusy !== null}
                onClick={() => void handleRegenerateAudio('sentence')}
              >
                {audioBusy === 'sentence' ? 'Regenerating…' : 'Regenerate sentence audio'}
              </button>
            ) : null}
          </>
        ) : null}
        {!aiReady ? (
          <span className="field-hint">
            Configure Gemini in Settings to enable auto-fill.
          </span>
        ) : null}
      </div>

      {audioStatus ? (
        <div className="inline-banner inline-banner-info" role="status">
          {audioStatus}
        </div>
      ) : null}

      <div className="form-grid-2">
        <div className="field-group">
          <label htmlFor="ed-pos" className="field-label">
            Part of speech
          </label>
          <select
            id="ed-pos"
            className="select-input"
            value={partOfSpeech}
            onChange={(e) => setPartOfSpeech(e.target.value as PartOfSpeech)}
          >
            {PARTS_OF_SPEECH.map((pos) => (
              <option key={pos} value={pos}>
                {pos}
              </option>
            ))}
          </select>
        </div>

        <div className="field-group">
          <label htmlFor="ed-syllables" className="field-label">
            Syllables
          </label>
          <input
            id="ed-syllables"
            type="text"
            className="text-input"
            value={syllables}
            onChange={(e) => setSyllables(e.target.value)}
            placeholder="e.g. re·sil·ient"
          />
        </div>
      </div>

      <div className="field-group">
        <label htmlFor="ed-def" className="field-label">
          Definitions (one per line)
        </label>
        <textarea
          id="ed-def"
          className="textarea-input"
          style={{ minHeight: 110 }}
          value={definitionsText}
          onChange={(e) => setDefinitionsText(e.target.value)}
          placeholder="One definition per line (one is picked at random in Meaning mode)"
        />
      </div>

      <div className="field-group">
        <label htmlFor="ed-sentences" className="field-label">
          Example sentences (one per line)
        </label>
        <textarea
          id="ed-sentences"
          className="textarea-input"
          value={sentencesText}
          onChange={(e) => setSentencesText(e.target.value)}
          placeholder="Read aloud when requested during practice"
        />
      </div>

      <div className="field-group">
        <label htmlFor="ed-distractors" className="field-label">
          Wrong choices for Meaning mode (one per line)
        </label>
        <textarea
          id="ed-distractors"
          className="textarea-input"
          style={{ minHeight: 110 }}
          value={distractorsText}
          onChange={(e) => setDistractorsText(e.target.value)}
          placeholder="Plausible wrong meanings"
        />
      </div>

      <div className="field-group">
        <label htmlFor="ed-tip" className="field-label">
          Spelling memory tip
        </label>
        <input
          id="ed-tip"
          type="text"
          className="text-input"
          value={spellingTip}
          onChange={(e) => setSpellingTip(e.target.value)}
          placeholder="e.g. Double 'c' and double 'm' in accommodate"
        />
      </div>

      <div className="form-grid-2">
        <div className="field-group">
          <label htmlFor="ed-synonyms" className="field-label">
            Synonyms (comma-separated)
          </label>
          <input
            id="ed-synonyms"
            type="text"
            className="text-input"
            value={synonymsText}
            onChange={(e) => setSynonymsText(e.target.value)}
            placeholder="tough, adaptable"
          />
        </div>
        <div className="field-group">
          <label htmlFor="ed-antonyms" className="field-label">
            Antonyms (comma-separated)
          </label>
          <input
            id="ed-antonyms"
            type="text"
            className="text-input"
            value={antonymsText}
            onChange={(e) => setAntonymsText(e.target.value)}
            placeholder="fragile, brittle"
          />
        </div>
      </div>

      <div className="field-group">
        <label htmlFor="ed-tags" className="field-label">
          Tags / Lists (comma-separated)
        </label>
        <input
          id="ed-tags"
          type="text"
          className="text-input"
          value={tagsText}
          onChange={(e) => setTagsText(e.target.value)}
          placeholder="e.g. Week 5, From Book, Silent Letters"
        />
      </div>
    </ModalDialog>
  );
}
