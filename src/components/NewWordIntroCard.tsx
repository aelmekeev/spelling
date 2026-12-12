import { useCallback, useEffect, useMemo, useState } from 'react';
import { speakText, stopSpeaking, unlockAudio } from '../lib/audio.ts';
import { getWordDefinitions } from '../lib/meaningOptions.ts';
import { formatPracticeModeLabel, type PracticeEventMode } from '../lib/spacedRepetition.ts';
import type { AppSettings, WordEntry } from '../types/word.ts';

interface NewWordIntroCardProps {
  word: WordEntry;
  mode: PracticeEventMode;
  settings: AppSettings;
  onReady: () => void;
}

export function NewWordIntroCard({
  word,
  mode,
  settings,
  onReady,
}: NewWordIntroCardProps) {
  const [speaking, setSpeaking] = useState(false);
  const [audioNotice, setAudioNotice] = useState<string | null>(null);

  const definitions = useMemo(() => getWordDefinitions(word), [word]);
  const primaryDefinition = definitions[0] ?? '';
  const extraDefinitions = definitions.slice(1);
  const sentence = word.exampleSentences.find((s) => s.trim().length > 0)?.trim() ?? '';

  const playWord = useCallback(
    async (isAutoPlay = false) => {
      setSpeaking(true);
      if (!isAutoPlay) setAudioNotice(null);
      try {
        const res = await speakText({
          text: word.word,
          kind: 'word',
          settings,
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
        audioVersion: word.audioVersion,
      });
      setAudioNotice(res.notice ?? null);
    } finally {
      setSpeaking(false);
    }
  }, [sentence, word.audioVersion, settings]);

  useEffect(() => {
    setAudioNotice(null);
    if (settings.autoPlayWordAudio) {
      void playWord(true);
    }
    return () => {
      stopSpeaking();
    };
  }, [word.id, settings.autoPlayWordAudio, playWord]);

  const handleReady = useCallback(() => {
    unlockAudio();
    stopSpeaking();
    onReady();
  }, [onReady]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        handleReady();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleReady]);

  return (
    <section className="card intro-word-card" aria-label="New word study preview">
      <div className="intro-word-stack">
        <div style={{ textAlign: 'center' }}>
          <span className="spelling-stage-label">
            New word · Take a few seconds to learn it
          </span>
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
            onClick={() => void playWord(false)}
          >
            {speaking ? 'Loading audio…' : 'Say word'}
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
          <p className="field-hint" role="status" style={{ margin: 0, textAlign: 'center' }}>
            {audioNotice}
          </p>
        ) : null}

        <div className="intro-word-details">
          {primaryDefinition ? (
            <div>
              <span className="intro-detail-label">Meaning</span>
              <p className="intro-detail-meaning">{primaryDefinition}</p>
              {extraDefinitions.length > 0 ? (
                <p className="field-hint" style={{ margin: '4px 0 0' }}>
                  <strong>Also:</strong> {extraDefinitions.join(' · ')}
                </p>
              ) : null}
            </div>
          ) : null}

          {sentence ? (
            <div>
              <span className="intro-detail-label">Example</span>
              <p className="intro-detail-sentence">“{sentence}”</p>
            </div>
          ) : null}

          {word.spellingTip ? (
            <div>
              <span className="intro-detail-label">Spelling tip</span>
              <p style={{ margin: '2px 0 0', fontSize: '0.96rem' }}>{word.spellingTip}</p>
            </div>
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

        <div className="intro-word-footer">
          <span className="field-hint">
            Next up: {formatPracticeModeLabel(mode)}
          </span>
          <button
            type="button"
            className="btn btn-primary btn-lg"
            autoFocus
            onClick={handleReady}
          >
            I’m ready — test me
          </button>
        </div>
      </div>
    </section>
  );
}
