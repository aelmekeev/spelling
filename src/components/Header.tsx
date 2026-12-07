import type { AuthUser } from '../types/word.ts';
import type { AdminTab } from './AdminDashboard.tsx';

export type ActiveTab = 'practice' | 'words' | 'stats';

interface HeaderProps {
  activeTab: ActiveTab;
  adminTab: AdminTab;
  inSession: boolean;
  hideNav?: boolean;
  wordCount: number;
  flaggedWordCount?: number;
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
  hideNav = false,
  flaggedWordCount = 0,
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
        <div className="header-top-row">
          <button
            type="button"
            className="brand"
            onClick={() => {
              if (hideNav) return;
              if (isAdmin) onSelectAdminTab('users');
              else onSelectTab('practice');
            }}
            aria-label="Wordbook 11+ Home"
          >
            <span className="brand-mark" aria-hidden="true">
              W
            </span>
            <span>
              <span className="brand-title">Wordbook 11+</span>
              {isAdmin ? <span className="brand-sub">Admin Console</span> : null}
            </span>
          </button>

          <div className="header-actions">
            <button
              type="button"
              className="icon-btn"
              onClick={onOpenSettings}
              aria-label="Settings"
              title="Settings"
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
            </button>

            {authUser && !isPreview ? (
              <button
                type="button"
                className="icon-btn"
                onClick={onLogout}
                aria-label={`Log out (${authUser.username})`}
                title={`Log out (${authUser.username})`}
              >
                <svg
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                  <polyline points="16 17 21 12 16 7" />
                  <line x1="21" y1="12" x2="9" y2="12" />
                </svg>
              </button>
            ) : null}
          </div>
        </div>

        {!hideNav ? (
          <nav aria-label="Primary" className="primary-nav">
            {isAdmin ? (
              <>
                <button
                  type="button"
                  className="nav-btn"
                  aria-current={adminTab === 'users' ? 'page' : undefined}
                  onClick={() => onSelectAdminTab('users')}
                >
                  Users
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
                  className="nav-btn nav-btn-with-badge"
                  aria-current={activeTab === 'words' ? 'page' : undefined}
                  aria-label={
                    flaggedWordCount > 0
                      ? `Words (${flaggedWordCount} flagged word${flaggedWordCount === 1 ? '' : 's'} need attention)`
                      : 'Words'
                  }
                  title={
                    flaggedWordCount > 0
                      ? `${flaggedWordCount} flagged word${flaggedWordCount === 1 ? '' : 's'} need attention`
                      : undefined
                  }
                  onClick={() => onSelectTab('words')}
                >
                  <span>Words</span>
                  {flaggedWordCount > 0 ? (
                    <span className="nav-alert-icon" aria-hidden="true">
                      <svg
                        width="15"
                        height="15"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.4"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <circle cx="12" cy="12" r="10" />
                        <line x1="12" y1="8" x2="12" y2="12" />
                        <line x1="12" y1="16" x2="12.01" y2="16" />
                      </svg>
                    </span>
                  ) : null}
                </button>
                <button
                  type="button"
                  className="nav-btn"
                  aria-current={activeTab === 'stats' ? 'page' : undefined}
                  onClick={() => onSelectTab('stats')}
                >
                  Stats
                </button>
              </>
            )}
          </nav>
        ) : null}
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
