export type ActiveTab = 'practice' | 'words';

interface HeaderProps {
  activeTab: ActiveTab;
  inSession: boolean;
  wordCount: number;
  onSelectTab: (tab: ActiveTab) => void;
  onOpenSettings: () => void;
}

export function Header({
  activeTab,
  inSession,
  wordCount,
  onSelectTab,
  onOpenSettings,
}: HeaderProps) {
  return (
    <header className="app-header">
      <a href="#main-content" className="skip-link visually-hidden">
        Skip to main content
      </a>
      <div className="header-inner">
        <button
          type="button"
          className="brand"
          onClick={() => onSelectTab('practice')}
          aria-label="Wordbook 11+ Home"
        >
          <span className="brand-mark" aria-hidden="true">
            W
          </span>
          <span>
            <span className="brand-title">Wordbook 11+</span>
            <span className="brand-sub">British English Study</span>
          </span>
        </button>

        <nav aria-label="Primary" className="primary-nav">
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
          <button type="button" className="nav-btn" onClick={onOpenSettings}>
            Settings
          </button>
        </nav>
      </div>
    </header>
  );
}
