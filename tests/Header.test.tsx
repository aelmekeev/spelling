// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Header } from '../src/components/Header.tsx';

describe('Header component', () => {
  afterEach(() => {
    cleanup();
  });

  it('displays the attention indicator on Words tab when flagged words exist and hides it when 0', () => {
    const { rerender } = render(
      <Header
        activeTab="practice"
        adminTab="users"
        inSession={false}
        wordCount={20}
        flaggedWordCount={2}
        authUser={{ id: 'u_1', username: 'maya', role: 'user', readOnly: false }}
        onSelectTab={vi.fn()}
        onSelectAdminTab={vi.fn()}
        onOpenSettings={vi.fn()}
        onLogout={vi.fn()}
        onExitPreview={vi.fn()}
      />
    );

    const wordsBtnFlagged = screen.getByRole('button', {
      name: 'Words (2 flagged words need attention)',
    });
    expect(wordsBtnFlagged).toBeTruthy();
    expect(wordsBtnFlagged.querySelector('.nav-alert-icon')).not.toBeNull();

    rerender(
      <Header
        activeTab="practice"
        adminTab="users"
        inSession={false}
        wordCount={20}
        flaggedWordCount={0}
        authUser={{ id: 'u_1', username: 'maya', role: 'user', readOnly: false }}
        onSelectTab={vi.fn()}
        onSelectAdminTab={vi.fn()}
        onOpenSettings={vi.fn()}
        onLogout={vi.fn()}
        onExitPreview={vi.fn()}
      />
    );

    const wordsBtnClean = screen.getByRole('button', { name: 'Words' });
    expect(wordsBtnClean.querySelector('.nav-alert-icon')).toBeNull();
  });

  it('hides navigation on auth screens and shows preview banner instead of logout during Admin Preview', () => {
    const { rerender } = render(
      <Header
        activeTab="practice"
        adminTab="users"
        inSession={false}
        hideNav
        wordCount={0}
        authUser={null}
        onSelectTab={vi.fn()}
        onSelectAdminTab={vi.fn()}
        onOpenSettings={vi.fn()}
        onLogout={vi.fn()}
        onExitPreview={vi.fn()}
      />
    );

    expect(screen.queryByRole('navigation', { name: 'Primary' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Log out/i })).toBeNull();

    rerender(
      <Header
        activeTab="practice"
        adminTab="users"
        inSession={false}
        wordCount={12}
        authUser={{
          id: 'u_1',
          username: 'maya',
          role: 'admin_preview',
          readOnly: true,
          adminUsername: 'admin',
        }}
        onSelectTab={vi.fn()}
        onSelectAdminTab={vi.fn()}
        onOpenSettings={vi.fn()}
        onLogout={vi.fn()}
        onExitPreview={vi.fn()}
      />
    );

    expect(screen.queryByRole('button', { name: /Log out/i })).toBeNull();
    expect(screen.getByRole('button', { name: 'Exit preview' })).toBeTruthy();
  });
});
