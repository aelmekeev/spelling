import { useCallback, useEffect, useMemo, useState } from 'react';
import { speakText, stopSpeaking } from '../lib/audio.ts';
import { getWordDefinitions } from '../lib/meaningOptions.ts';
import {
  buildSynonymAntonymQuestion,
  type SynonymAntonymQuestion,
} from '../lib/synonymAntonymOptions.ts';
import type { AppSettings, WordEntry } from '../types/word.ts';

interface SynonymAntonymPracticeProps {
  word: WordEntry;
  allWords: WordEntry[];
  settings: AppSettings;
  onComplete: (outcome: 'correct' | 'hinted' | 'incorrect', detail?: string) => void;
}

const CHOICE_LABELS = ['A', 'B', 'C', 'D'] as const;

export function SynonymAntonymPractice({
  word,
  allWords,
  settings,
  onComplete,
}: SynonymAntonymPracticeProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const [audioNotice, setAudioNotice] = useState<string | null>(null);

  const question = useMemo<SynonymAntonymQuestion>(
    () => buildSynonymAntonymQuestion(word, allWords),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [word.id]
  );

  const definitions = useMemo(() => getWordDefinitions(word), [word]);
  const sentence = word.exampleSentences.find((s) => s.trim().length > 0)?.trim() ?? '';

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

  const selectedOption = question.options.find((o) => o.id === selectedId) ?? null;
  const revealed = selectedOption !== null;
  const isCorrect = Boolean(selectedOption?.isCorrect);
  const isSynonym = question.relation === 'synonym';

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      if (revealed) {
        if (e.key === 'Enter') {
          e.preventDefault();
          onComplete(
            isCorrect ? 'correct' : 'incorrect',
            isCorrect ? undefined : `Chose "${selectedOption?.text ?? ''}"`
          );
        }
        return;
      }
      const key = e.key.toLowerCase();
      const idx = ['1', '2', '3', '4'].indexOf(key);
      const letterIdx = ['a', 'b', 'c', 'd'].indexOf(key);
      const targetIdx = idx !== -1 ? idx : letterIdx;
      if (targetIdx !== -1 && question.options[targetIdx]) {
        setSelectedId(question.options[targetIdx].id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [revealed, isCorrect, selectedOption, question.options, onComplete]);

  return (
    <section className="card" aria-label="Synonyms and antonyms practice">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div style={{ textAlign: 'center' }}>
          <div style={{ marginBottom: 8 }}>
            <span
              className={`relation-pill ${isSynonym ? 'relation-pill-synonym' : 'relation-pill-antonym'}`}
            >
              {isSynonym ? 'Closest in meaning (Synonym)' : 'Opposite in meaning (Antonym)'}
            </span>
          </div>
          <span className="spelling-stage-label">
            {isSynonym
              ? 'Which word is closest in meaning to'
              : 'Which word means the opposite of'}
          </span>
          <h2 className="word-headline">{word.word}</h2>
          <div className="word-meta-row">
            {word.partOfSpeech !== 'other' ? <span>{word.partOfSpeech}</span> : null}
            {word.syllables ? <span>· {word.syllables}</span> : null}
          </div>
        </div>

        <div className="audio-controls">
          <button type="button" className="btn" onClick={() => void handlePlayWord()}>
            {speaking ? 'Loading audio…' : 'Say word'}
          </button>
        </div>

        {audioNotice ? (
          <p className="field-hint" role="status" style={{ margin: 0, textAlign: 'center' }}>
            {audioNotice}
          </p>
        ) : null}

        <div className="choice-list cloze-choice-grid" role="group" aria-label="Word options">
          {question.options.map((opt, idx) => {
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
                    {opt.text}
                  </strong>
                  {revealed && opt.note ? (
                    <span className="field-hint" style={{ display: 'block', marginTop: 3 }}>
                      {opt.note}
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
              <strong>
                {isCorrect
                  ? isSynonym
                    ? `Spot on — “${question.correctAnswer}” is closest in meaning to “${word.word}”`
                    : `Spot on — “${question.correctAnswer}” is the opposite of “${word.word}”`
                  : isSynonym
                    ? `Not quite — “${question.correctAnswer}” is closest in meaning to “${word.word}”`
                    : `Not quite — “${question.correctAnswer}” is the opposite of “${word.word}”`}
              </strong>
              <button
                type="button"
                className="btn btn-primary"
                autoFocus
                onClick={() =>
                  onComplete(
                    isCorrect ? 'correct' : 'incorrect',
                    isCorrect ? undefined : `Chose "${selectedOption?.text ?? ''}"`
                  )
                }
              >
                Next word
              </button>
            </div>

            {definitions.length > 0 ? (
              <p style={{ margin: 0, color: 'var(--ink-muted)' }}>{definitions[0]}</p>
            ) : null}

            {sentence ? (
              <p style={{ margin: 0, fontFamily: 'var(--font-serif)', fontStyle: 'italic' }}>
                “{sentence}”
              </p>
            ) : null}

            {word.synonyms.length > 0 || word.antonyms.length > 0 ? (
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
