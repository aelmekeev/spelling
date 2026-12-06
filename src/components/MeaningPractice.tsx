import { useCallback, useEffect, useMemo, useState } from 'react';
import { speakText, stopSpeaking } from '../lib/audio.ts';
import type { AppSettings, WordEntry } from '../types/word.ts';

interface MeaningPracticeProps {
  word: WordEntry;
  allWords: WordEntry[];
  settings: AppSettings;
  onComplete: (outcome: 'correct' | 'hinted' | 'incorrect', detail?: string) => void;
}

interface ChoiceOption {
  id: string;
  text: string;
  isCorrect: boolean;
}

const CHOICE_LABELS = ['A', 'B', 'C', 'D'] as const;

function shuffle<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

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

  const options = useMemo<ChoiceOption[]>(() => {
    const chosenDistractors = shuffle(word.distractors).slice(0, 3);

    // If a manually added word has fewer than 3 distractors, borrow definitions from other words
    if (chosenDistractors.length < 3) {
      const fallbacks = shuffle(
        allWords
          .filter(
            (other) =>
              other.id !== word.id &&
              other.definition.trim() &&
              other.definition.trim().toLowerCase() !== word.definition.trim().toLowerCase()
          )
          .map((other) => other.definition.trim())
      );
      for (const fb of fallbacks) {
        if (chosenDistractors.length >= 3) break;
        if (!chosenDistractors.some((d) => d.toLowerCase() === fb.toLowerCase())) {
          chosenDistractors.push(fb);
        }
      }
    }

    const combined: ChoiceOption[] = [
      { id: 'correct', text: word.definition, isCorrect: true },
      ...chosenDistractors.map((text, idx) => ({
        id: `d_${idx}`,
        text,
        isCorrect: false,
      })),
    ];

    return shuffle(combined);
  }, [word.id, word.definition, word.distractors, allWords]);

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
      const res = await speakText({ text: word.word, kind: 'word', settings });
      setAudioNotice(res.notice ?? null);
    } finally {
      setSpeaking(false);
    }
  }, [word.word, settings]);

  const handlePlaySentence = useCallback(async () => {
    if (!sentence) return;
    setUsedSentenceClue(true);
    setShowSentenceText(true);
    setSpeaking(true);
    setAudioNotice(null);
    try {
      const res = await speakText({ text: sentence, kind: 'sentence', settings });
      setAudioNotice(res.notice ?? null);
    } finally {
      setSpeaking(false);
    }
  }, [sentence, settings]);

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
                <span>{opt.text}</span>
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
