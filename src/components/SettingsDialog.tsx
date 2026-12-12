import { useEffect, useState } from 'react';
import { idbClearAudioCache } from '../lib/storage/indexedDb.ts';
import { remoteHealthCheck } from '../lib/storage/remoteApi.ts';
import type {
  AppSettings,
  AuthUser,
  BackendMode,
  KeyboardLayout,
  ThemeName,
  TtsProvider,
} from '../types/word.ts';
import { ModalDialog } from './ModalDialog.tsx';

interface SettingsDialogProps {
  open: boolean;
  settings: AppSettings;
  authUser: AuthUser | null;
  onClose: () => void;
  onSave: (next: AppSettings) => void;
}

export function SettingsDialog({
  open,
  settings,
  authUser,
  onClose,
  onSave,
}: SettingsDialogProps) {
  const [draft, setDraft] = useState<AppSettings>(settings);
  const showAdminInfraSection =
    !authUser || authUser.role === 'admin';
  const [testState, setTestState] = useState<{ kind: 'idle' | 'ok' | 'err'; msg: string }>({
    kind: 'idle',
    msg: '',
  });
  const [cacheClearedMsg, setCacheClearedMsg] = useState('');

  useEffect(() => {
    if (open) {
      setDraft(settings);
      setTestState({ kind: 'idle', msg: '' });
      setCacheClearedMsg('');
    }
  }, [open, settings]);

  const update = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  const handleTestServer = async () => {
    setTestState({ kind: 'idle', msg: 'Checking connection…' });
    try {
      const res = await remoteHealthCheck({
        serverUrl: draft.serverUrl,
      });
      setTestState({
        kind: 'ok',
        msg: res.aiConfigured
          ? 'Connected! User accounts, shared wordbook, and Gemini AI proxy are ready.'
          : 'Connected! User accounts & sync ready (GEMINI_API_KEY not set on server yet).',
      });
    } catch (err) {
      setTestState({
        kind: 'err',
        msg: err instanceof Error ? err.message : 'Connection failed.',
      });
    }
  };

  return (
    <ModalDialog
      open={open}
      title="Settings & Customisation"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              onSave(draft);
              onClose();
            }}
          >
            Save settings
          </button>
        </>
      }
    >
      {/* Section 1: Appearance & Practice Preferences */}
      <div className="card-subtle" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <h2 style={{ margin: 0, fontSize: '1rem' }}>Look &amp; Practice Customisation</h2>

        <div className="form-grid-2">
          <div className="field-group">
            <label htmlFor="set-theme" className="field-label">
              Colour theme
            </label>
            <select
              id="set-theme"
              className="select-input"
              value={draft.theme}
              onChange={(e) => update('theme', e.target.value as ThemeName)}
            >
              <option value="paper">Warm Paper (calm cream)</option>
              <option value="crisp">Crisp Light (clean white)</option>
              <option value="evening">Evening Dark</option>
            </select>
          </div>

          <div className="field-group">
            <label htmlFor="set-keyboard" className="field-label">
              On-screen keyboard layout
            </label>
            <select
              id="set-keyboard"
              className="select-input"
              value={draft.keyboardLayout}
              onChange={(e) => update('keyboardLayout', e.target.value as KeyboardLayout)}
            >
              <option value="qwerty">QWERTY (standard)</option>
              <option value="abc">Alphabetical (A–Z)</option>
            </select>
          </div>
        </div>

        <div className="form-grid-2">
          <div className="field-group">
            <label htmlFor="set-rate" className="field-label">
              Reading speed ({draft.speechRate.toFixed(2)}×)
            </label>
            <input
              id="set-rate"
              type="range"
              min={0.7}
              max={1.15}
              step={0.05}
              value={draft.speechRate}
              onChange={(e) => update('speechRate', Number(e.target.value))}
            />
          </div>

          <div className="field-group">
            <label htmlFor="set-session-size" className="field-label">
              Default session length
            </label>
            <select
              id="set-session-size"
              className="select-input"
              value={draft.defaultSessionSize}
              onChange={(e) => update('defaultSessionSize', Number(e.target.value))}
            >
              <option value={5}>5 words</option>
              <option value={8}>8 words</option>
              <option value={10}>10 words</option>
              <option value={15}>15 words</option>
            </select>
          </div>
        </div>

        <div className="field-group">
          <label htmlFor="set-daily-goal" className="field-label">
            Daily study goal
          </label>
          <select
            id="set-daily-goal"
            className="select-input"
            value={draft.dailyGoal}
            onChange={(e) => update('dailyGoal', Number(e.target.value))}
          >
            <option value={10}>10 words / day</option>
            <option value={15}>15 words / day</option>
            <option value={20}>20 words / day</option>
            <option value={30}>30 words / day (recommended)</option>
            <option value={40}>40 words / day</option>
            <option value={50}>50 words / day</option>
          </select>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={draft.autoPlayWordAudio}
              onChange={(e) => update('autoPlayWordAudio', e.target.checked)}
            />
            <span>Automatically say each word when a spelling card opens</span>
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={draft.showWordLengthSlots}
              onChange={(e) => update('showWordLengthSlots', e.target.checked)}
            />
            <span>Show blank letter slots (reveals word length in Spelling mode)</span>
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={draft.requireRetypeOnMistake}
              onChange={(e) => update('requireRetypeOnMistake', e.target.checked)}
            />
            <span>After a spelling mistake, ask to type the word cleanly once</span>
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={draft.showSynonymsOnReveal}
              onChange={(e) => update('showSynonymsOnReveal', e.target.checked)}
            />
            <span>Show synonyms &amp; antonyms after answering Meaning cards</span>
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={draft.introduceNewWordsFirst}
              onChange={(e) => update('introduceNewWordsFirst', e.target.checked)}
            />
            <span>Introduce brand-new words with a short study card before testing</span>
          </label>
        </div>

        <div className="field-group">
          <label htmlFor="set-tts-provider" className="field-label">
            Voice reader
          </label>
          <select
            id="set-tts-provider"
            className="select-input"
            value={draft.ttsProvider}
            onChange={(e) => update('ttsProvider', e.target.value as TtsProvider)}
          >
            <option value="gemini-with-fallback">
              Gemini British Neural Voice (cached) + device fallback
            </option>
            <option value="browser-only">Device British English voice only (free/offline)</option>
          </select>
        </div>

        <div className="toolbar-group">
          <button
            type="button"
            className="btn btn-sm"
            onClick={async () => {
              await idbClearAudioCache();
              setCacheClearedMsg('Cached audio cleared on this device.');
            }}
          >
            Clear cached audio
          </button>
          {cacheClearedMsg ? <span className="field-hint">{cacheClearedMsg}</span> : null}
        </div>
      </div>

      {/* Section 2: Storage & Gemini Connection (Admin / pre-login setup / standalone local-only mode) */}
      {showAdminInfraSection ? (
        <div className="card-subtle" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <h2 style={{ margin: 0, fontSize: '1rem' }}>Storage, Sync &amp; Gemini AI</h2>

        <div className="field-group">
          <label htmlFor="set-backend" className="field-label">
            Connection mode
          </label>
          <select
            id="set-backend"
            className="select-input"
            value={draft.backendMode}
            onChange={(e) => update('backendMode', e.target.value as BackendMode)}
          >
            <option value="local-browser">
              This device only (IndexedDB + direct Gemini key)
            </option>
            <option value="remote-server">
              Shared server (Cloudflare Worker)
            </option>
          </select>
        </div>

        {draft.backendMode === 'local-browser' ? (
          <>
            <div className="field-group">
              <label htmlFor="set-gemini-key" className="field-label">
                Gemini API Key (saved only in this browser)
              </label>
              <input
                id="set-gemini-key"
                type="password"
                className="text-input"
                value={draft.geminiApiKey}
                onChange={(e) => update('geminiApiKey', e.target.value)}
                placeholder="AIza..."
                autoComplete="off"
              />
              <p className="field-hint">
                Never committed to git. For shared sync across devices without putting your key in the
                browser, switch to Shared Server mode (Cloudflare Worker).
              </p>
            </div>

            <div className="form-grid-2">
              <div className="field-group">
                <label htmlFor="set-gemini-model" className="field-label">
                  Gemini model
                </label>
                <input
                  id="set-gemini-model"
                  type="text"
                  className="text-input"
                  value={draft.geminiModel}
                  onChange={(e) => update('geminiModel', e.target.value)}
                  placeholder="gemini-3.5-flash-lite"
                />
              </div>
              <div className="field-group">
                <label htmlFor="set-gemini-tts-model" className="field-label">
                  Gemini TTS model
                </label>
                <input
                  id="set-gemini-tts-model"
                  type="text"
                  className="text-input"
                  value={draft.geminiTtsModel}
                  onChange={(e) => update('geminiTtsModel', e.target.value)}
                  placeholder="gemini-3.8-flash-lite-tts"
                />
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="field-group">
              <label htmlFor="set-server-url" className="field-label">
                Cloudflare Worker URL
              </label>
              <input
                id="set-server-url"
                type="url"
                className="text-input"
                value={draft.serverUrl}
                onChange={(e) => update('serverUrl', e.target.value)}
                placeholder="https://wordbook-worker.yourname.workers.dev (leave blank if same host)"
              />
              <p className="field-hint">
                User accounts, 5-digit PIN login, Admin console, and the shared common wordbook are
                managed automatically by this server.
              </p>
            </div>

            <div className="toolbar-group">
              <button type="button" className="btn btn-sm" onClick={() => void handleTestServer()}>
                Test connection
              </button>
              {testState.msg ? (
                <span
                  className="field-hint"
                  style={{
                    color:
                      testState.kind === 'ok'
                        ? 'var(--success)'
                        : testState.kind === 'err'
                          ? 'var(--danger)'
                          : 'var(--ink-muted)',
                  }}
                >
                  {testState.msg}
                </span>
              ) : null}
            </div>
          </>
        )}
        </div>
      ) : null}
    </ModalDialog>
  );
}
