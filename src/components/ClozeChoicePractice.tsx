import { useCallback, useEffect, useMemo, useState } from 'react';
import { speakText, stopSpeaking } from '../lib/audio.ts';
import {
  buildClozeWordChoices,
  pickClozeSentence,
  type ClozeChoiceOption,
} from '../lib/clozeOptions.ts';
import { maskWordInSentence } from '../lib/diff.ts';
import { getWordDefinitions } from '../lib/meaningOptions.ts';
import type { AppSettings, WordEntry } from '../types/word.ts';

interface ClozeChoicePracticeProps {
  word: WordEntry;
  allWords: WordEntry[];
  settings: AppSettings;
  onComplete: (outcome: 'correct' | 'hinted' | 'incorrect', detail?: string) => void;
}

const CHOICE_LABELS = ['A', 'B', 'C', 'D'] as const;

export function ClozeChoicePractice({
  word,
  allWords,
  settings,
  onComplete,
}: ClozeChoicePracticeProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const [audioNotice, setAudioNotice] = useState<string | null>(null);

  const sentence = useMemo(
    () => pickClozeSentence(word),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [word.id]
  );

  const maskedSentence = useMemo(
    () => (sentence ? maskWordInSentence(sentence, word.word) : ''),
    [sentence, word.word]
  );

  const options = useMemo<ClozeChoiceOption[]>(
    () => buildClozeWordChoices(word, allWords),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [word.id]
  );

  const definitions = useMemo(() => getWordDefinitions(word), [word]);

  useEffect(() => {
    setSelectedId(null);
    setAudioNotice(null);
    return () => {
      stopSpeaking();
    };
  }, [word.id]);

  const handlePlayWord = useCallback(async () => {
    setSpeaking(true);
    setAudioNotice(null);
    try {
      const res = await speakText({
        text: word.word,
        kind: 'word',
        settings,
        audioVersion: word.audioVersion,
      });
      setAudioNotice(res.notice ?? null);
    } finally {
      setSpeaking(false);
    }
  }, [word.word, word.audioVersion, settings]);

  const selectedOption = options.find((o) => o.id === selectedId) ?? null;
  const revealed = selectedOption !== null;
  const isCorrect = Boolean(selectedOption?.isCorrect);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      if (revealed) {
        if (e.key === 'Enter') {
          e.preventDefault();
          onComplete(
            isCorrect ? 'correct' : 'incorrect',
            isCorrect ? undefined : `Chose "${selectedOption?.word ?? ''}"`
          );
        }
        return;
      }
      const key = e.key.toLowerCase();
      const idx = ['1', '2', '3', '4'].indexOf(key);
      const letterIdx = ['a', 'b', 'c', 'd'].indexOf(key);
      const targetIdx = idx !== -1 ? idx : letterIdx;
      if (targetIdx !== -1 && options[targetIdx]) {
        setSelectedId(options[targetIdx].id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [revealed, isCorrect, selectedOption, options, onComplete]);

  return (
    <section className="card" aria-label="Cloze choice practice">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div style={{ textAlign: 'center' }}>
          <span className="spelling-stage-label">Choose the word that fits the blank</span>
          <p className="cloze-sentence-prompt">“{maskedSentence || sentence}”</p>
          {word.partOfSpeech !== 'other' ? (
            <div className="word-meta-row">
              <span>{word.partOfSpeech}</span>
            </div>
          ) : null}
        </div>

        <div className="choice-list cloze-choice-grid" role="group" aria-label="Word options">
          {options.map((opt, idx) => {
            let stateClass = '';
            if (revealed) {
              if (opt.isCorrect) stateClass = 'is-correct';
              else if (opt.id === selectedId) stateClass = 'is-wrong';
            }
            return (
              <button
                key={opt.id}
                type="button"
                className={`choice-card ${stateClass}`}
                disabled={revealed}
                onClick={() => setSelectedId(opt.id)}
              >
                <span className="choice-letter" aria-hidden="true">
                  {CHOICE_LABELS[idx] ?? idx + 1}
                </span>
                <span>
                  <strong style={{ fontFamily: 'var(--font-serif)', fontSize: '1.12rem' }}>
                    {opt.word}
                  </strong>
                  {revealed && opt.definition ? (
                    <span className="field-hint" style={{ display: 'block', marginTop: 3 }}>
                      {opt.definition}
                    </span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>

        {revealed ? (
          <div className={`feedback-panel ${isCorrect ? 'feedback-correct' : 'feedback-wrong'}`}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <div>
                <strong>
                  {isCorrect
                    ? 'Fits naturally in the sentence'
                    : `Not quite — “${word.word}” fits this sentence`}
                </strong>
                <div
                  style={{
                    fontFamily: 'var(--font-serif)',
                    fontSize: '1.35rem',
                    fontWeight: 700,
                    marginTop: 4,
                  }}
                >
                  {word.word}
                  {word.syllables ? (
                    <span
                      className="field-hint"
                      style={{ fontFamily: 'var(--font-sans)', marginLeft: 10 }}
                    >
                      {word.syllables}
                    </span>
                  ) : null}
                </div>
              </div>
              <div className="toolbar-group">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void handlePlayWord()}
                >
                  {speaking ? 'Loading audio…' : 'Say word'}
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  autoFocus
                  onClick={() =>
                    onComplete(
                      isCorrect ? 'correct' : 'incorrect',
                      isCorrect ? undefined : `Chose "${selectedOption?.word ?? ''}"`
                    )
                  }
                >
                  Next word
                </button>
              </div>
            </div>

            {audioNotice ? (
              <p className="field-hint" role="status" style={{ margin: 0 }}>
                {audioNotice}
              </p>
            ) : null}

            {sentence ? (
              <p style={{ margin: 0, fontFamily: 'var(--font-serif)', fontStyle: 'italic' }}>
                “{sentence}”
              </p>
            ) : null}

            {definitions.length > 0 ? (
              <p style={{ margin: 0, color: 'var(--ink-muted)' }}>{definitions[0]}</p>
            ) : null}

            {settings.showSynonymsOnReveal &&
            (word.synonyms.length > 0 || word.antonyms.length > 0) ? (
              <div className="word-row-badges">
                {word.synonyms.length > 0 ? (
                  <span className="badge badge-familiar">
                    Synonyms: {word.synonyms.join(', ')}
                  </span>
                ) : null}
                {word.antonyms.length > 0 ? (
                  <span className="badge">Antonyms: {word.antonyms.join(', ')}</span>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
