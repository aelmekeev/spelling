import { useEffect, useState } from 'react';
import {
  PARTS_OF_SPEECH,
  validateWordPayload,
  validateWordText,
  type PartOfSpeech,
  type ValidatedWordInput,
} from '../../shared/validation.ts';
import { enrichWordWithAi, isAiAvailable } from '../lib/storage/adapter.ts';
import type { AppSettings, WordEntry } from '../types/word.ts';
import { ModalDialog } from './ModalDialog.tsx';

interface WordEditorDialogProps {
  open: boolean;
  editingWord: WordEntry | null;
  settings: AppSettings;
  onClose: () => void;
  onSave: (input: ValidatedWordInput, existing?: WordEntry) => Promise<void>;
}

export function WordEditorDialog({
  open,
  editingWord,
  settings,
  onClose,
  onSave,
}: WordEditorDialogProps) {
  const [word, setWord] = useState('');
  const [contextNote, setContextNote] = useState('');
  const [partOfSpeech, setPartOfSpeech] = useState<PartOfSpeech>('other');
  const [syllables, setSyllables] = useState('');
  const [definition, setDefinition] = useState('');
  const [sentencesText, setSentencesText] = useState('');
  const [distractorsText, setDistractorsText] = useState('');
  const [synonymsText, setSynonymsText] = useState('');
  const [antonymsText, setAntonymsText] = useState('');
  const [spellingTip, setSpellingTip] = useState('');
  const [tagsText, setTagsText] = useState('');

  const [aiBusy, setAiBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const aiReady = isAiAvailable(settings);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setContextNote('');
    if (editingWord) {
      setWord(editingWord.word);
      setPartOfSpeech(editingWord.partOfSpeech);
      setSyllables(editingWord.syllables);
      setDefinition(editingWord.definition);
      setSentencesText(editingWord.exampleSentences.join('\n'));
      setDistractorsText(editingWord.distractors.join('\n'));
      setSynonymsText(editingWord.synonyms.join(', '));
      setAntonymsText(editingWord.antonyms.join(', '));
      setSpellingTip(editingWord.spellingTip);
      setTagsText(editingWord.tags.join(', '));
    } else {
      setWord('');
      setPartOfSpeech('other');
      setSyllables('');
      setDefinition('');
      setSentencesText('');
      setDistractorsText('');
      setSynonymsText('');
      setAntonymsText('');
      setSpellingTip('');
      setTagsText('');
    }
  }, [open, editingWord]);

  const handleAutoFill = async () => {
    setError(null);
    const check = validateWordText(word);
    if (!check.ok) {
      setError(check.error);
      return;
    }
    setAiBusy(true);
    try {
      const data = await enrichWordWithAi(settings, check.value, contextNote);
      setWord(data.word);
      setPartOfSpeech(data.partOfSpeech);
      setSyllables(data.syllables);
      setDefinition(data.definition);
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

    const candidate = {
      id: editingWord?.id,
      word,
      partOfSpeech,
      syllables,
      definition,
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
      await onSave(checked.value, editingWord ?? undefined);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save word.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalDialog
      open={open}
      title={editingWord ? `Edit “${editingWord.word}”` : 'Add a new word'}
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
            disabled={saving || aiBusy}
            onClick={() => void handleSave()}
          >
            {saving ? 'Saving…' : 'Save word'}
          </button>
        </>
      }
    >
      {error ? (
        <div className="inline-banner inline-banner-error" role="alert">
          {error}
        </div>
      ) : null}

      <div className="form-grid-2">
        <div className="field-group">
          <label htmlFor="ed-word" className="field-label">
            Word (British English)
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

      <div>
        <button
          type="button"
          className="btn btn-soft"
          disabled={!aiReady || aiBusy || !word.trim()}
          onClick={() => void handleAutoFill()}
        >
          {aiBusy ? 'Generating with Gemini…' : 'Auto-fill with Gemini'}
        </button>
        {!aiReady ? (
          <span className="field-hint" style={{ marginLeft: 10 }}>
            Configure Gemini in Settings to enable auto-fill.
          </span>
        ) : null}
      </div>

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
          10yo-friendly definition
        </label>
        <textarea
          id="ed-def"
          className="textarea-input"
          value={definition}
          onChange={(e) => setDefinition(e.target.value)}
          placeholder="Clear British English definition without repeating the word itself"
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
          Confusing multiple-choice distractors (one per line, 3–4 recommended)
        </label>
        <textarea
          id="ed-distractors"
          className="textarea-input"
          style={{ minHeight: 110 }}
          value={distractorsText}
          onChange={(e) => setDistractorsText(e.target.value)}
          placeholder="Plausible wrong meanings with matching grammar and length"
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
