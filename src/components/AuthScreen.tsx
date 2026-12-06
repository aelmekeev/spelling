import { useEffect, useState } from 'react';
import { validateFiveDigitPin, validateUsername } from '../../shared/auth.ts';
import { remoteGetAuthConfig, remoteLogin, remoteRegister } from '../lib/storage/remoteApi.ts';
import type { AppSettings, AuthUser } from '../types/word.ts';

interface AuthScreenProps {
  settings: AppSettings;
  onAuthenticated: (token: string, user: AuthUser) => void;
  onOpenSettings: () => void;
}

export function AuthScreen({ settings, onAuthenticated, onOpenSettings }: AuthScreenProps) {
  const [tab, setTab] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [authConfig, setAuthConfig] = useState<{
    inviteRequired: boolean;
    maxNewUsersPerDay: number;
    remainingSignupsToday: number;
  } | null>(null);

  useEffect(() => {
    let active = true;
    remoteGetAuthConfig({ serverUrl: settings.serverUrl })
      .then((cfg) => {
        if (active) setAuthConfig(cfg);
      })
      .catch(() => {
        if (active) setAuthConfig(null);
      });
    return () => {
      active = false;
    };
  }, [settings.serverUrl]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (tab === 'register') {
      const uCheck = validateUsername(username);
      if (!uCheck.ok) {
        setError(uCheck.error);
        return;
      }
      const pCheck = validateFiveDigitPin(pin);
      if (!pCheck.ok) {
        setError(pCheck.error);
        return;
      }
      if (pin.trim() !== confirmPin.trim()) {
        setError('Both 5-digit PIN fields must match.');
        return;
      }
      if (authConfig?.inviteRequired && !inviteCode.trim()) {
        setError('Please enter the family invite code.');
        return;
      }

      setBusy(true);
      try {
        const res = await remoteRegister(
          { serverUrl: settings.serverUrl },
          {
            username: uCheck.value,
            pin: pCheck.value,
            inviteCode: inviteCode.trim() || undefined,
          }
        );
        onAuthenticated(res.token, res.user);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not create account.');
      } finally {
        setBusy(false);
      }
      return;
    }

    if (!username.trim() || !pin.trim()) {
      setError('Please enter your username and PIN.');
      return;
    }
    setBusy(true);
    try {
      const res = await remoteLogin(
        { serverUrl: settings.serverUrl },
        { username: username.trim(), pin: pin.trim() }
      );
      onAuthenticated(res.token, res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ maxWidth: 460, margin: '28px auto 0' }}>
      <section className="card" aria-label="Account sign in">
        <div style={{ marginBottom: 18 }}>
          <h1 id="main-heading" className="page-title" style={{ fontSize: '1.55rem' }} tabIndex={-1}>
            {tab === 'login' ? 'Sign in to Wordbook 11+' : 'Create a student account'}
          </h1>
          <p className="page-subtitle">
            {tab === 'login'
              ? 'Use your username and PIN to access your word list and progress on this device.'
              : 'Choose a username and a 5-digit PIN so you can sign in from any device.'}
          </p>
        </div>

        <div className="toolbar-group" style={{ marginBottom: 18 }} role="tablist" aria-label="Sign in or create account">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'login'}
            className={`btn btn-sm ${tab === 'login' ? 'btn-primary' : ''}`}
            onClick={() => {
              setTab('login');
              setError(null);
            }}
          >
            Sign in
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'register'}
            className={`btn btn-sm ${tab === 'register' ? 'btn-primary' : ''}`}
            onClick={() => {
              setTab('register');
              setError(null);
            }}
          >
            Create account
          </button>
        </div>

        {error ? (
          <div className="inline-banner inline-banner-error" role="alert" style={{ marginBottom: 14 }}>
            {error}
          </div>
        ) : null}

        <form onSubmit={(e) => void handleSubmit(e)} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="field-group">
            <label htmlFor="auth-username" className="field-label">
              Username
            </label>
            <input
              id="auth-username"
              type="text"
              className="text-input"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder={tab === 'login' ? 'Your username (or admin)' : 'e.g. maya'}
              autoComplete="username"
              maxLength={24}
              required
            />
          </div>

          <div className="field-group">
            <label htmlFor="auth-pin" className="field-label">
              {tab === 'register' ? '5-digit PIN' : 'PIN'}
            </label>
            <input
              id="auth-pin"
              type="password"
              inputMode={tab === 'register' ? 'numeric' : 'text'}
              className="text-input"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              placeholder={tab === 'register' ? '5 digits, e.g. 48291' : 'Enter your PIN'}
              autoComplete={tab === 'login' ? 'current-password' : 'new-password'}
              maxLength={tab === 'register' ? 5 : 64}
              required
            />
          </div>

          {tab === 'register' ? (
            <>
              <div className="field-group">
                <label htmlFor="auth-confirm-pin" className="field-label">
                  Confirm 5-digit PIN
                </label>
                <input
                  id="auth-confirm-pin"
                  type="password"
                  inputMode="numeric"
                  className="text-input"
                  value={confirmPin}
                  onChange={(e) => setConfirmPin(e.target.value)}
                  placeholder="Re-enter your 5-digit PIN"
                  autoComplete="new-password"
                  maxLength={5}
                  required
                />
              </div>

              {authConfig?.inviteRequired ? (
                <div className="field-group">
                  <label htmlFor="auth-invite" className="field-label">
                    Family invite code
                  </label>
                  <input
                    id="auth-invite"
                    type="password"
                    className="text-input"
                    value={inviteCode}
                    onChange={(e) => setInviteCode(e.target.value)}
                    placeholder="Ask your parent/admin for the invite code"
                    autoComplete="off"
                    required
                  />
                </div>
              ) : null}

              {authConfig ? (
                <p className="field-hint">
                  New accounts available today: {authConfig.remainingSignupsToday} of{' '}
                  {authConfig.maxNewUsersPerDay}. Your login will be remembered on this device until
                  you log out.
                </p>
              ) : null}
            </>
          ) : (
            <p className="field-hint">
              Your session stays signed in on this device until you click Log out.
            </p>
          )}

          <div className="toolbar" style={{ marginTop: 4 }}>
            <button
              type="submit"
              className="btn btn-primary btn-lg"
              disabled={
                busy ||
                (tab === 'register' && authConfig !== null && authConfig.remainingSignupsToday <= 0)
              }
            >
              {busy
                ? tab === 'login'
                  ? 'Signing in…'
                  : 'Creating account…'
                : tab === 'login'
                  ? 'Sign in'
                  : 'Create account'}
            </button>
            <button type="button" className="btn btn-sm" onClick={onOpenSettings}>
              Connection settings
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
