import { useCallback, useEffect, useRef, useState } from 'react';
import type { ValidatedExplainResult } from '../../shared/validation.ts';
import { speakText, stopSpeaking } from '../lib/audio.ts';
import { getWordDefinitions } from '../lib/meaningOptions.ts';
import {
  isSecureContextForMic,
  isVoiceRecordingSupported,
  VoiceRecorderSession,
  type VoiceRecording,
} from '../lib/recorder.ts';
import { evaluateExplanationWithAi, isAiAvailable } from '../lib/storage/adapter.ts';
import type { AppSettings, WordEntry } from '../types/word.ts';

interface ExplainPracticeProps {
  word: WordEntry;
  settings: AppSettings;
  onOpenSettings: () => void;
  onComplete: (outcome: 'spot_on' | 'almost' | 'not_quite', detail?: string) => void;
}

export function ExplainPractice({
  word,
  settings,
  onOpenSettings,
  onComplete,
}: ExplainPracticeProps) {
  const recorderRef = useRef<VoiceRecorderSession | null>(null);
  const [status, setStatus] = useState<'idle' | 'recording' | 'checking' | 'result'>('idle');
  const [seconds, setSeconds] = useState(0);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ValidatedExplainResult | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const [audioNotice, setAudioNotice] = useState<string | null>(null);

  const aiReady = isAiAvailable(settings);
  const micSupported = isVoiceRecordingSupported();
  const secureOk = isSecureContextForMic();

  useEffect(() => {
    setStatus('idle');
    setSeconds(0);
    setLevel(0);
    setError(null);
    setResult(null);
    return () => {
      recorderRef.current?.cancel();
      stopSpeaking();
    };
  }, [word.id]);

  useEffect(() => {
    if (status !== 'recording') return;
    const id = window.setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [status]);

  const submitRecording = useCallback(
    async (recording: VoiceRecording) => {
      if (recording.durationMs < 500) {
        setStatus('idle');
        setError('That recording was very short. Tap Start, explain the word, then tap Stop.');
        return;
      }
      setStatus('checking');
      setError(null);
      try {
        const allDefs = getWordDefinitions(word);
        const evaluated = await evaluateExplanationWithAi(settings, {
          word: word.word,
          definition: allDefs.join(' | ').slice(0, 280),
          audioBase64: recording.audioBase64,
          mimeType: recording.mimeType,
        });
        setResult(evaluated);
        setStatus('result');
      } catch (err) {
        setStatus('idle');
        setError(err instanceof Error ? err.message : 'Could not evaluate recording.');
      }
    },
    [settings, word.word, word.definition]
  );

  const handleCancelRecording = () => {
    recorderRef.current?.cancel();
    recorderRef.current = null;
    setStatus('idle');
    setSeconds(0);
    setLevel(0);
    setError(null);
  };

  const handleToggleRecording = async () => {
    if (status === 'recording') {
      try {
        const rec = await recorderRef.current?.stop();
        setLevel(0);
        if (rec) {
          await submitRecording(rec);
        }
      } catch (err) {
        setStatus('idle');
        setError(err instanceof Error ? err.message : 'Recording failed.');
      }
      return;
    }

    stopSpeaking();
    setError(null);
    setSeconds(0);
    setLevel(0);
    const session = new VoiceRecorderSession();
    recorderRef.current = session;
    try {
      await session.start({
        onLevel: (lvl) => setLevel(lvl),
        onAutoStop: (rec) => {
          setLevel(0);
          void submitRecording(rec);
        },
      });
      setStatus('recording');
    } catch (err) {
      setStatus('idle');
      const isDenied =
        err instanceof DOMException
          ? err.name === 'NotAllowedError'
          : err instanceof Error && err.message.toLowerCase().includes('not allowed');
      setError(
        isDenied
          ? 'Microphone access was blocked by the browser or device. On iPad, check Settings → Privacy & Security → Microphone (and Screen Time restrictions) for your browser, then reload.'
          : err instanceof Error
            ? err.message
            : 'Could not access the microphone. Check browser microphone permissions.'
      );
    }
  };

  const verdictLabel =
    result?.verdict === 'spot_on'
      ? 'Spot on'
      : result?.verdict === 'almost'
        ? 'Almost there'
        : 'Not quite yet';

  const verdictClass =
    result?.verdict === 'spot_on'
      ? 'feedback-correct'
      : result?.verdict === 'almost'
        ? 'feedback-almost'
        : 'feedback-wrong';

  return (
    <section className="card" aria-label="Explain aloud practice">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div style={{ textAlign: 'center' }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
            <span className="spelling-stage-label">Explain in your own words</span>
            <span className="badge badge-experimental">Experimental</span>
          </div>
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
            disabled={status === 'recording'}
            onClick={async () => {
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
            }}
          >
            {speaking ? 'Loading audio…' : 'Say word'}
          </button>
          {word.exampleSentences[0] ? (
            <button
              type="button"
              className="btn btn-soft"
              disabled={status === 'recording'}
              onClick={async () => {
                setSpeaking(true);
                setAudioNotice(null);
                try {
                  const res = await speakText({
                    text: word.exampleSentences[0],
                    kind: 'sentence',
                    settings,
                    audioVersion: word.audioVersion,
                  });
                  setAudioNotice(res.notice ?? null);
                } finally {
                  setSpeaking(false);
                }
              }}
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

        {!aiReady ? (
          <div className="inline-banner inline-banner-info">
            Explain mode sends your short voice note to Gemini to check your explanation.{' '}
            <button
              type="button"
              className="btn btn-sm"
              style={{ marginLeft: 8 }}
              onClick={onOpenSettings}
            >
              Configure Gemini in Settings
            </button>
          </div>
        ) : null}

        {!secureOk || !micSupported ? (
          <div className="inline-banner inline-banner-error" role="alert">
            {!secureOk
              ? 'iPad and desktop browsers require HTTPS (or localhost) to use the microphone.'
              : 'Voice recording is not supported in this browser.'}
          </div>
        ) : null}

        {error ? (
          <div className="inline-banner inline-banner-error" role="alert">
            {error}
          </div>
        ) : null}

        {status !== 'result' ? (
          <div className="recorder-box">
            <p style={{ margin: 0, textAlign: 'center', color: 'var(--ink-muted)', maxWidth: 460 }}>
              Tell me what <strong>{word.word}</strong> means in your own words. Bonus points if you
              also use it in a sentence!
            </p>

            <div className="audio-controls">
              <button
                type="button"
                className={`btn btn-primary mic-btn ${status === 'recording' ? 'is-recording' : ''}`}
                disabled={!aiReady || !secureOk || !micSupported || status === 'checking'}
                onClick={() => void handleToggleRecording()}
              >
                {status === 'recording'
                  ? `Stop & check (${seconds}s)`
                  : status === 'checking'
                    ? 'Listening & checking…'
                    : 'Start recording'}
              </button>

              {status === 'recording' ? (
                <button
                  type="button"
                  className="btn btn-lg"
                  onClick={handleCancelRecording}
                >
                  Cancel
                </button>
              ) : null}
            </div>

            {status === 'recording' ? (
              <div className="level-meter" aria-hidden="true">
                <div
                  className="level-meter-fill"
                  style={{ width: `${Math.max(8, Math.round(level * 100))}%` }}
                />
              </div>
            ) : null}

            <p className="field-hint" style={{ textAlign: 'center' }}>
              Up to 30 seconds · Audio is evaluated by Gemini and immediately discarded.
            </p>
          </div>
        ) : result ? (
          <div className={`feedback-panel ${verdictClass}`}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <strong style={{ fontSize: '1.12rem' }}>
                {verdictLabel}
                {result.usedInSentence ? ' · Great example sentence!' : ''}
              </strong>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setResult(null);
                    setStatus('idle');
                  }}
                >
                  Try again
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  autoFocus
                  onClick={() => onComplete(result.verdict, result.transcript)}
                >
                  Next word
                </button>
              </div>
            </div>

            <p style={{ margin: 0 }}>{result.feedback}</p>

            {result.followUpTip ? (
              <p style={{ margin: 0, fontSize: '0.92rem', color: 'var(--ink-muted)' }}>
                <strong>Tip:</strong> {result.followUpTip}
              </p>
            ) : null}

            {result.transcript ? (
              <p className="field-hint" style={{ margin: 0 }}>
                Heard: “{result.transcript}”
              </p>
            ) : null}

            {getWordDefinitions(word).length > 0 ? (
              <p style={{ margin: 0, fontSize: '0.92rem' }}>
                <strong>Reference meaning:</strong> {getWordDefinitions(word).join(' · ')}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
