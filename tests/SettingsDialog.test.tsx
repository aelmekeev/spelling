// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsDialog } from '../src/components/SettingsDialog.tsx';
import { DEFAULT_SETTINGS } from '../src/types/word.ts';

vi.mock('../src/lib/storage/indexedDb.ts', () => ({
  idbClearAudioCache: vi.fn(async () => {}),
}));

describe('SettingsDialog visibility by role', () => {
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    };
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('shows Voice reader and Clear cached audio to logged-in students while hiding connection settings', () => {
    const onSave = vi.fn();
    render(
      <SettingsDialog
        open
        settings={{ ...DEFAULT_SETTINGS, backendMode: 'remote-server', serverUrl: 'https://worker.example' }}
        authUser={{ id: 'u_1', username: 'maya', role: 'user', readOnly: false }}
        onClose={vi.fn()}
        onSave={onSave}
      />
    );

    const voiceSelect = screen.getByLabelText('Voice reader') as HTMLSelectElement;
    expect(voiceSelect.value).toBe('gemini-with-fallback');
    expect(screen.getByRole('button', { name: 'Clear cached audio' })).toBeTruthy();

    // Infrastructure/connection settings remain hidden for students
    expect(screen.queryByLabelText('Connection mode')).toBeNull();
    expect(screen.queryByLabelText('Cloudflare Worker URL')).toBeNull();

    // Student can switch to offline device voice, toggle off Introduce New Words First, and save
    const introToggle = screen.getByLabelText(
      /Introduce brand-new words with a short study card before testing/i
    ) as HTMLInputElement;
    expect(introToggle.checked).toBe(true);
    fireEvent.click(introToggle);

    fireEvent.change(voiceSelect, { target: { value: 'browser-only' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ ttsProvider: 'browser-only', introduceNewWordsFirst: false })
    );
  });

  it('shows both Look & Practice and Storage/Sync settings for Admin', () => {
    render(
      <SettingsDialog
        open
        settings={{ ...DEFAULT_SETTINGS, backendMode: 'remote-server', serverUrl: 'https://worker.example' }}
        authUser={{ id: 'admin', username: 'admin', role: 'admin', readOnly: false }}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />
    );

    expect(screen.getByLabelText('Voice reader')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Clear cached audio' })).toBeTruthy();
    expect(screen.getByLabelText('Connection mode')).toBeTruthy();
    expect(screen.getByLabelText('Cloudflare Worker URL')).toBeTruthy();
  });
});
