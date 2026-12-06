import type { AuthUser } from '../types/word.ts';
import type { AdminTab } from './AdminDashboard.tsx';

export type ActiveTab = 'practice' | 'words' | 'stats';

interface HeaderProps {
  activeTab: ActiveTab;
  adminTab: AdminTab;
  inSession: boolean;
  wordCount: number;
  authUser: AuthUser | null;
  onSelectTab: (tab: ActiveTab) => void;
  onSelectAdminTab: (tab: AdminTab) => void;
  onOpenSettings: () => void;
  onLogout: () => void;
  onExitPreview: () => void;
}

export function Header({
  activeTab,
  adminTab,
  inSession,
  wordCount,
  authUser,
  onSelectTab,
  onSelectAdminTab,
  onOpenSettings,
  onLogout,
  onExitPreview,
}: HeaderProps) {
  const isAdmin = authUser?.role === 'admin';
  const isPreview = authUser?.role === 'admin_preview';

  return (
    <header className="app-header">
      <a href="#main-content" className="skip-link visually-hidden">
        Skip to main content
      </a>
      <div className="header-inner">
        <button
          type="button"
          className="brand"
          onClick={() => (isAdmin ? onSelectAdminTab('users') : onSelectTab('practice'))}
          aria-label="Wordbook 11+ Home"
        >
          <span className="brand-mark" aria-hidden="true">
            W
          </span>
          <span>
            <span className="brand-title">Wordbook 11+</span>
            <span className="brand-sub">
              {isAdmin ? 'Admin Console' : 'British English Study'}
            </span>
          </span>
        </button>

        <nav aria-label="Primary" className="primary-nav">
          {isAdmin ? (
            <>
              <button
                type="button"
                className="nav-btn"
                aria-current={adminTab === 'users' ? 'page' : undefined}
                onClick={() => onSelectAdminTab('users')}
              >
                Users &amp; Progress
              </button>
              <button
                type="button"
                className="nav-btn"
                aria-current={adminTab === 'common' ? 'page' : undefined}
                onClick={() => onSelectAdminTab('common')}
              >
                Common Words
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="nav-btn"
                aria-current={activeTab === 'practice' && !inSession ? 'page' : undefined}
                onClick={() => onSelectTab('practice')}
              >
                Practice
              </button>
              <button
                type="button"
                className="nav-btn"
                aria-current={activeTab === 'words' ? 'page' : undefined}
                onClick={() => onSelectTab('words')}
              >
                Word List ({wordCount})
              </button>
              <button
                type="button"
                className="nav-btn"
                aria-current={activeTab === 'stats' ? 'page' : undefined}
                onClick={() => onSelectTab('stats')}
              >
                Statistics
              </button>
            </>
          )}
          <button type="button" className="nav-btn" onClick={onOpenSettings}>
            Settings
          </button>
          {authUser && !isPreview ? (
            <button
              type="button"
              className="nav-btn"
              onClick={onLogout}
              title={`Signed in as ${authUser.username} — click to log out and forget this device`}
            >
              {authUser.username} · Log out
            </button>
          ) : null}
        </nav>
      </div>

      {isPreview ? (
        <div className="preview-banner" role="status">
          <div className="preview-banner-inner">
            <span>
              <strong>Preview debug mode:</strong> viewing as <strong>{authUser.username}</strong> —
              actions and practice answers will <strong>not</strong> be saved to their statistics.
            </span>
            <button type="button" className="btn btn-sm btn-primary" onClick={onExitPreview}>
              Exit preview
            </button>
          </div>
        </div>
      ) : null}
    </header>
  );
}
