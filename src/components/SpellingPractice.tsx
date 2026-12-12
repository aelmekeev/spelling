import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { speakText, stopSpeaking } from '../lib/audio.ts';
import { diffSpelling, isSpellingExactMatch, maskWordInSentence, stripDiacritics } from '../lib/diff.ts';
import type { AppSettings, WordEntry } from '../types/word.ts';
import { CustomKeyboard } from './CustomKeyboard.tsx';

interface SpellingPracticeProps {
  word: WordEntry;
  settings: AppSettings;
  onComplete: (outcome: 'correct' | 'hinted' | 'incorrect', detail?: string) => void;
}

type Stage = 'attempt' | 'retype' | 'done';

export function SpellingPractice({ word, settings, onComplete }: SpellingPracticeProps) {
  const [typed, setTyped] = useState('');
  const [stage, setStage] = useState<Stage>('attempt');
  const [firstAttempt, setFirstAttempt] = useState('');
  const [usedHint, setUsedHint] = useState(false);
  const [showMaskedSentence, setShowMaskedSentence] = useState(false);
  const [showFirstLetter, setShowFirstLetter] = useState(false);
  const [showSyllableHint, setShowSyllableHint] = useState(false);
  const [retypeSuccess, setRetypeSuccess] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [audioNotice, setAudioNotice] = useState<string | null>(null);
  const letterDisplayRef = useRef<HTMLDivElement | null>(null);
  const [sentenceIndex] = useState(() =>
    word.exampleSentences.length > 0
      ? Math.floor(Math.random() * word.exampleSentences.length)
      : 0
  );

  const sentence = word.exampleSentences[sentenceIndex] ?? '';
  const maskedSentence = useMemo(
    () => (sentence ? maskWordInSentence(sentence, word.word) : ''),
    [sentence, word.word]
  );

  const playWord = useCallback(
    async (slow = false, isAutoPlay = false) => {
      setSpeaking(true);
      if (!isAutoPlay) setAudioNotice(null);
      try {
        const res = await speakText({
          text: word.word,
          kind: 'word',
          settings,
          slow,
          isAutoPlay,
          audioVersion: word.audioVersion,
        });
        setAudioNotice(res.notice ?? null);
      } finally {
        setSpeaking(false);
      }
    },
    [word.word, word.audioVersion, settings]
  );

  const playSentence = useCallback(async () => {
    if (!sentence) return;
    setSpeaking(true);
    setAudioNotice(null);
    try {
      const res = await speakText({
        text: sentence,
        kind: 'sentence',
        settings,
        slow: false,
        audioVersion: word.audioVersion,
      });
      setAudioNotice(res.notice ?? null);
    } finally {
      setSpeaking(false);
    }
  }, [sentence, word.audioVersion, settings]);

  useEffect(() => {
    setTyped('');
    setStage('attempt');
    setFirstAttempt('');
    setUsedHint(false);
    setShowMaskedSentence(false);
    setShowFirstLetter(false);
    setShowSyllableHint(false);
    setRetypeSuccess(false);
    setAudioNotice(null);

    if (settings.autoPlayWordAudio) {
      void playWord(false, true);
    }
    return () => {
      stopSpeaking();
    };
  }, [word.id, settings.autoPlayWordAudio, playWord]);

  const handleSubmit = useCallback(() => {
    const clean = typed.trim();
    if (!clean) return;

    if (stage === 'attempt') {
      const matched = isSpellingExactMatch(clean, word.word);
      setFirstAttempt(clean);
      if (matched) {
        setStage('done');
      } else if (settings.requireRetypeOnMistake) {
        setStage('retype');
        setTyped('');
      } else {
        setStage('done');
      }
      return;
    }

    if (stage === 'retype') {
      if (isSpellingExactMatch(clean, word.word)) {
        setRetypeSuccess(true);
        setStage('done');
      } else {
        // Shake/clear gently so she can type it cleanly
        setTyped('');
      }
    }
  }, [typed, stage, word.word, settings.requireRetypeOnMistake]);

  const diffCells = useMemo(() => {
    if (!firstAttempt) return [];
    return diffSpelling(firstAttempt, word.word);
  }, [firstAttempt, word.word]);

  const wasFirstTryCorrect = firstAttempt !== '' && isSpellingExactMatch(firstAttempt, word.word);
  const showSlots = settings.showWordLengthSlots && stage === 'attempt';
  const targetChars = [...word.word];

  const handleContinue = () => {
    const outcome = wasFirstTryCorrect ? (usedHint ? 'hinted' : 'correct') : 'incorrect';
    onComplete(outcome, wasFirstTryCorrect ? undefined : `Typed "${firstAttempt}"`);
  };

  useEffect(() => {
    if (stage === 'retype') {
      letterDisplayRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [stage]);

  const showKeyboard = stage !== 'done';

  return (
    <div className={showKeyboard ? 'spelling-practice-wrap spelling-practice-has-dock' : 'spelling-practice-wrap'}>
      <section className="card" aria-label="Spelling practice">
      <div className="spelling-prompt-area">
        <span className="spelling-stage-label">
          {stage === 'retype'
            ? 'Look closely, then type it cleanly once'
            : 'Listen and spell the word'}
        </span>

        <div className="audio-controls">
          <button
            type="button"
            className="btn btn-primary btn-lg"
            onClick={() => void playWord(false, false)}
          >
            {speaking ? 'Loading audio…' : 'Say word'}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void playWord(true, false)}
          >
            Slowly
          </button>
          {sentence ? (
            <button
              type="button"
              className="btn btn-soft"
              onClick={() => void playSentence()}
            >
              Hear in a sentence
            </button>
          ) : null}
        </div>

        {audioNotice ? (
          <p className="field-hint" role="status" style={{ margin: 0 }}>
            {audioNotice}
          </p>
        ) : null}

        {/* Optional gentle hints before submitting */}
        {stage === 'attempt' ? (
          <div className="audio-controls" aria-label="Optional hints">
            {sentence && !showMaskedSentence ? (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setShowMaskedSentence(true);
                  setUsedHint(true);
                }}
              >
                Show blanked sentence
              </button>
            ) : null}
            {!showFirstLetter ? (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setShowFirstLetter(true);
                  setUsedHint(true);
                  if (!typed) setTyped(stripDiacritics(word.word[0] ?? '').toLowerCase());
                }}
              >
                First letter
              </button>
            ) : null}
            {word.syllables && !showSyllableHint ? (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setShowSyllableHint(true);
                  setUsedHint(true);
                }}
              >
                Syllable count
              </button>
            ) : null}
          </div>
        ) : null}

        {showMaskedSentence && maskedSentence ? (
          <p className="sentence-clue-box">{maskedSentence}</p>
        ) : null}

        {showSyllableHint && word.syllables && stage === 'attempt' ? (
          <p className="field-hint">
            {word.syllables.split(/[·-]/).length} syllables · {word.word.length} letters
            {word.partOfSpeech !== 'other' ? ` · ${word.partOfSpeech}` : ''}
          </p>
        ) : null}

        {/* Visual feedback when first attempt missed (shown during retype or done) */}
        {firstAttempt && !wasFirstTryCorrect ? (
          <div className="feedback-panel feedback-wrong" style={{ width: '100%', textAlign: 'left' }}>
            <div>
              <strong>Correct spelling:</strong>{' '}
              <span style={{ fontFamily: 'var(--font-serif)', fontSize: '1.35rem', fontWeight: 700 }}>
                {word.word}
              </span>
              {word.syllables ? (
                <span className="field-hint" style={{ marginLeft: 10 }}>
                  ({word.syllables})
                </span>
              ) : null}
            </div>
            <div>
              <span className="field-hint" style={{ display: 'block', marginBottom: 6 }}>
                Your attempt compared letter by letter:
              </span>
              <div className="diff-strip" aria-label={`Comparison of ${firstAttempt} against ${word.word}`}>
                {diffCells.map((cell, idx) => (
                  <span key={idx} className={`diff-char diff-${cell.kind}`}>
                    {cell.kind === 'missing' ? cell.expected : cell.actual}
                  </span>
                ))}
              </div>
            </div>
            {word.spellingTip ? (
              <p style={{ margin: 0, fontSize: '0.94rem' }}>
                <strong>Tip:</strong> {word.spellingTip}
              </p>
            ) : null}
          </div>
        ) : null}

        {/* Non-editable letter display — prevents iPadOS from opening the native keyboard */}
        {stage !== 'done' ? (
          <div
            ref={letterDisplayRef}
            className="letter-display"
            aria-live="polite"
            aria-label={typed ? `Typed letters: ${typed}` : 'No letters typed yet'}
          >
            {showSlots ? (
              targetChars.map((ch, idx) => {
                if (ch === ' ') {
                  return <span key={idx} className="letter-tile-space" aria-hidden="true" />;
                }
                const entered = typed[idx];
                return (
                  <span
                    key={idx}
                    className={`letter-tile ${entered ? '' : 'letter-tile-empty'}`}
                  >
                    {entered ?? ''}
                  </span>
                );
              })
            ) : typed.length > 0 ? (
              <>
                {[...typed].map((ch, idx) =>
                  ch === ' ' ? (
                    <span key={idx} className="letter-tile-space" aria-hidden="true" />
                  ) : (
                    <span key={idx} className="letter-tile">
                      {ch}
                    </span>
                  )
                )}
                <span className="caret-bar" aria-hidden="true" />
              </>
            ) : (
              <span className="letter-placeholder">
                {stage === 'retype'
                  ? `Type "${word.word}" to lock it in`
                  : 'Tap the letters below (or use a keyboard)'}
              </span>
            )}
          </div>
        ) : null}

        {/* Done state */}
        {stage === 'done' ? (
          <div
            className={`feedback-panel ${wasFirstTryCorrect ? 'feedback-correct' : 'feedback-almost'}`}
            style={{ width: '100%', textAlign: 'left' }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <div>
                <strong style={{ fontSize: '1.08rem' }}>
                  {wasFirstTryCorrect
                    ? usedHint
                      ? 'Spelled correctly (with a hint)'
                      : 'Spot on — spelled accurately'
                    : retypeSuccess
                      ? 'Nicely corrected — saved for extra review'
                      : 'Reviewed — saved for extra practice'}
                </strong>
                <div style={{ fontFamily: 'var(--font-serif)', fontSize: '1.4rem', fontWeight: 700, marginTop: 4 }}>
                  {word.word}
                  {word.syllables ? (
                    <span className="field-hint" style={{ fontFamily: 'var(--font-sans)', marginLeft: 10 }}>
                      {word.syllables}
                    </span>
                  ) : null}
                </div>
              </div>
              <button
                type="button"
                className="btn btn-primary btn-lg"
                onClick={handleContinue}
                autoFocus
              >
                Next word
              </button>
            </div>
            {word.definition ? (
              <p style={{ margin: 0, color: 'var(--ink-muted)' }}>{word.definition}</p>
            ) : null}
            {sentence ? (
              <p style={{ margin: 0, fontFamily: 'var(--font-serif)', fontStyle: 'italic' }}>
                “{sentence}”
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>

      {showKeyboard ? (
        <div className="spelling-keyboard-dock">
          <div className="spelling-keyboard-dock-inner">
            <CustomKeyboard
              value={typed}
              layout={settings.keyboardLayout}
              submitLabel={stage === 'retype' ? 'Lock in' : 'Check spelling'}
              showPunctuation={word.word.includes('-') || word.word.includes("'")}
              onChange={setTyped}
              onSubmit={handleSubmit}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
