import { useCallback, useEffect, useMemo, useState } from 'react';
import { speakText, stopSpeaking } from '../lib/audio.ts';
import {
  buildMeaningChoices,
  getWordDefinitions,
  type MeaningChoiceOption,
} from '../lib/meaningOptions.ts';
import type { AppSettings, WordEntry } from '../types/word.ts';

interface MeaningPracticeProps {
  word: WordEntry;
  allWords: WordEntry[];
  settings: AppSettings;
  onComplete: (outcome: 'correct' | 'hinted' | 'incorrect', detail?: string) => void;
}

const CHOICE_LABELS = ['A', 'B', 'C', 'D'] as const;

export function MeaningPractice({
  word,
  allWords,
  settings,
  onComplete,
}: MeaningPracticeProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [usedSentenceClue, setUsedSentenceClue] = useState(false);
  const [showSentenceText, setShowSentenceText] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [audioNotice, setAudioNotice] = useState<string | null>(null);

  const sentence = word.exampleSentences[0] ?? '';

  const options = useMemo<MeaningChoiceOption[]>(
    () => buildMeaningChoices(word, allWords),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [word.id]
  );

  useEffect(() => {
    setSelectedId(null);
    setUsedSentenceClue(false);
    setShowSentenceText(false);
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

  const handlePlaySentence = useCallback(async () => {
    if (!sentence) return;
    setUsedSentenceClue(true);
    setShowSentenceText(true);
    setSpeaking(true);
    setAudioNotice(null);
    try {
      const res = await speakText({
        text: sentence,
        kind: 'sentence',
        settings,
        audioVersion: word.audioVersion,
      });
      setAudioNotice(res.notice ?? null);
    } finally {
      setSpeaking(false);
    }
  }, [sentence, word.audioVersion, settings]);

  const selectedOption = options.find((o) => o.id === selectedId) ?? null;
  const correctOption = options.find((o) => o.isCorrect) ?? null;
  const otherDefinitions = useMemo(
    () =>
      getWordDefinitions(word).filter(
        (d) => !correctOption || d.toLowerCase() !== correctOption.text.toLowerCase()
      ),
    [word, correctOption]
  );
  const revealed = selectedOption !== null;
  const isCorrect = Boolean(selectedOption?.isCorrect);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      if (revealed) {
        if (e.key === 'Enter') {
          e.preventDefault();
          onComplete(
            isCorrect ? (usedSentenceClue ? 'hinted' : 'correct') : 'incorrect',
            isCorrect ? undefined : `Chose "${selectedOption?.text ?? ''}"`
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
  }, [revealed, isCorrect, usedSentenceClue, selectedOption, options, onComplete]);

  return (
    <section className="card" aria-label="Word meaning practice">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div style={{ textAlign: 'center' }}>
          <span className="spelling-stage-label">Choose the best meaning</span>
          <h2 className="word-headline">{word.word}</h2>
          <div className="word-meta-row">
            {word.partOfSpeech !== 'other' ? <span>{word.partOfSpeech}</span> : null}
            {word.syllables ? <span>· {word.syllables}</span> : null}
          </div>
        </div>

        <div className="audio-controls">
          <button
            type="button"
            className="btn"
            onClick={() => void handlePlayWord()}
          >
            {speaking ? 'Loading audio…' : 'Say word'}
          </button>
          {sentence ? (
            <button
              type="button"
              className="btn btn-soft"
              onClick={() => void handlePlaySentence()}
            >
              Hear in a sentence
            </button>
          ) : null}
        </div>

        {audioNotice ? (
          <p className="field-hint" role="status" style={{ margin: 0, textAlign: 'center' }}>
            {audioNotice}
          </p>
        ) : null}

        {showSentenceText && sentence ? (
          <p className="sentence-clue-box" style={{ margin: '0 auto', textAlign: 'center' }}>
            “{sentence}”
          </p>
        ) : null}

        <div className="choice-list" role="group" aria-label="Meaning options">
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
                  {opt.text}
                  {revealed && opt.sourceWord ? (
                    <span className="field-hint" style={{ display: 'block', marginTop: 3 }}>
                      Meaning of “{opt.sourceWord}”
                    </span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>

        {revealed ? (
          <div className={`feedback-panel ${isCorrect ? 'feedback-correct' : 'feedback-wrong'}`}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <strong>
                {isCorrect
                  ? usedSentenceClue
                    ? 'Correct — good use of the sentence clue'
                    : 'Correct meaning'
                  : selectedOption?.sourceWord
                    ? `Not quite — that’s the meaning of “${selectedOption.sourceWord}”`
                    : 'Not quite — take a moment to read the true meaning'}
              </strong>
              <button
                type="button"
                className="btn btn-primary"
                autoFocus
                onClick={() =>
                  onComplete(
                    isCorrect ? (usedSentenceClue ? 'hinted' : 'correct') : 'incorrect',
                    isCorrect ? undefined : `Chose "${selectedOption?.text ?? ''}"`
                  )
                }
              >
                Next word
              </button>
            </div>
            {sentence ? (
              <p style={{ margin: 0, fontFamily: 'var(--font-serif)', fontStyle: 'italic' }}>
                “{sentence}”
              </p>
            ) : null}
            {otherDefinitions.length > 0 ? (
              <p style={{ margin: 0, fontSize: '0.9rem', color: 'var(--ink-muted)' }}>
                <strong>Also:</strong> {otherDefinitions.join(' · ')}
              </p>
            ) : null}
            {settings.showSynonymsOnReveal && (word.synonyms.length > 0 || word.antonyms.length > 0) ? (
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
