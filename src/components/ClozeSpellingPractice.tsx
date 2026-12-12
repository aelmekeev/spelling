import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { speakText, stopSpeaking } from '../lib/audio.ts';
import { pickClozeSentence } from '../lib/clozeOptions.ts';
import {
  diffSpelling,
  isSpellingExactMatch,
  maskWordInSentence,
  stripDiacritics,
} from '../lib/diff.ts';
import { getWordDefinitions } from '../lib/meaningOptions.ts';
import type { AppSettings, WordEntry } from '../types/word.ts';
import { CustomKeyboard } from './CustomKeyboard.tsx';

interface ClozeSpellingPracticeProps {
  word: WordEntry;
  settings: AppSettings;
  onComplete: (outcome: 'correct' | 'hinted' | 'incorrect', detail?: string) => void;
}

type Stage = 'attempt' | 'retype' | 'done';

export function ClozeSpellingPractice({
  word,
  settings,
  onComplete,
}: ClozeSpellingPracticeProps) {
  const [typed, setTyped] = useState('');
  const [stage, setStage] = useState<Stage>('attempt');
  const [firstAttempt, setFirstAttempt] = useState('');
  const [usedHint, setUsedHint] = useState(false);
  const [showFirstLetter, setShowFirstLetter] = useState(false);
  const [showSyllableHint, setShowSyllableHint] = useState(false);
  const [retypeSuccess, setRetypeSuccess] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [audioNotice, setAudioNotice] = useState<string | null>(null);
  const letterDisplayRef = useRef<HTMLDivElement | null>(null);

  const sentence = useMemo(
    () => pickClozeSentence(word),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [word.id]
  );

  const maskedSentence = useMemo(
    () => (sentence ? maskWordInSentence(sentence, word.word) : ''),
    [sentence, word.word]
  );

  const promptDefinition = useMemo(() => {
    const defs = getWordDefinitions(word);
    if (defs.length === 0) return '';
    return defs[Math.floor(Math.random() * defs.length)];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [word.id]);

  const playWord = useCallback(
    async (markAsHint: boolean) => {
      if (markAsHint) setUsedHint(true);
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
    },
    [word.word, word.audioVersion, settings]
  );

  useEffect(() => {
    setTyped('');
    setStage('attempt');
    setFirstAttempt('');
    setUsedHint(false);
    setShowFirstLetter(false);
    setShowSyllableHint(false);
    setRetypeSuccess(false);
    setAudioNotice(null);
    return () => {
      stopSpeaking();
    };
  }, [word.id]);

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
    <div
      className={
        showKeyboard ? 'spelling-practice-wrap spelling-practice-has-dock' : 'spelling-practice-wrap'
      }
    >
      <section className="card" aria-label="Cloze spelling practice">
        <div className="spelling-prompt-area">
          <span className="spelling-stage-label">
            {stage === 'retype'
              ? 'Look closely, then type it cleanly once'
              : 'Fill in the blank and spell the word'}
          </span>

          <p className="cloze-sentence-prompt">“{maskedSentence || sentence}”</p>

          {promptDefinition ? (
            <div className="cloze-meaning-clue">
              {word.partOfSpeech !== 'other' ? (
                <span className="badge" style={{ marginRight: 8 }}>
                  {word.partOfSpeech}
                </span>
              ) : null}
              <span>{promptDefinition}</span>
            </div>
          ) : null}

          {audioNotice ? (
            <p className="field-hint" role="status" style={{ margin: 0 }}>
              {audioNotice}
            </p>
          ) : null}

          {/* Optional hints — no auto-played audio so active recall earns dual mastery */}
          {stage === 'attempt' ? (
            <div className="audio-controls" aria-label="Optional hints">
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
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void playWord(true)}
              >
                {speaking ? 'Loading audio…' : 'Hear word (hint)'}
              </button>
            </div>
          ) : null}

          {showSyllableHint && word.syllables && stage === 'attempt' ? (
            <p className="field-hint" style={{ margin: 0 }}>
              {word.syllables.split(/[·-]/).length} syllables · {word.word.length} letters
              {word.partOfSpeech !== 'other' ? ` · ${word.partOfSpeech}` : ''}
            </p>
          ) : null}

          {firstAttempt && !wasFirstTryCorrect ? (
            <div
              className="feedback-panel feedback-wrong"
              style={{ width: '100%', textAlign: 'left' }}
            >
              <div>
                <strong>Correct word:</strong>{' '}
                <span
                  style={{ fontFamily: 'var(--font-serif)', fontSize: '1.35rem', fontWeight: 700 }}
                >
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
                <div
                  className="diff-strip"
                  aria-label={`Comparison of ${firstAttempt} against ${word.word}`}
                >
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

          {stage === 'done' ? (
            <div
              className={`feedback-panel ${wasFirstTryCorrect ? 'feedback-correct' : 'feedback-almost'}`}
              style={{ width: '100%', textAlign: 'left' }}
            >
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
                  <strong style={{ fontSize: '1.08rem' }}>
                    {wasFirstTryCorrect
                      ? usedHint
                        ? 'Spelled correctly (with a hint)'
                        : 'Spot on — recalled and spelled accurately'
                      : retypeSuccess
                        ? 'Nicely corrected — saved for extra review'
                        : 'Reviewed — saved for extra practice'}
                  </strong>
                  <div
                    style={{
                      fontFamily: 'var(--font-serif)',
                      fontSize: '1.4rem',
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
                    onClick={() => void playWord(false)}
                  >
                    {speaking ? 'Loading audio…' : 'Say word'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-lg"
                    onClick={handleContinue}
                    autoFocus
                  >
                    Next word
                  </button>
                </div>
              </div>
              {sentence ? (
                <p style={{ margin: 0, fontFamily: 'var(--font-serif)', fontStyle: 'italic' }}>
                  “{sentence}”
                </p>
              ) : null}
              {promptDefinition ? (
                <p style={{ margin: 0, color: 'var(--ink-muted)' }}>{promptDefinition}</p>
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
