import { displayFolder } from '../lib/projects';
import { ChevronsUpDown, FolderGit2, Menu as MenuIcon, Search, X } from 'lucide-react';
import type { ProjectLink } from '../app/commands';
import { useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { focusSearchBox } from './CommandPalette';
import { shortcutLabel } from '../lib/platform';
import { pathForRoute } from '../lib/routes';
import type { CurrentUser, ViewId } from '../lib/types';
import { AgentDot } from './AgentMark';
import { Menu } from './Menu';
import { Endorsement, Wordmark } from './MemoarMark';
import { IconButton, cn } from './ui';

/** The destinations, and the screens each one stays lit for. */
const NAV: Array<{ view: ViewId; label: string; also?: ViewId[] }> = [
  { view: 'timeline', label: 'Sessions', also: ['session', 'import'] },
  { view: 'projects', label: 'Projects', also: ['project'] },
  // Search has no item of its own. The box above the list is the one way in,
  // and Enter there opens the Search page.
  { view: 'memory', label: 'Memory' },
  { view: 'agents', label: 'Connect agents' },
  { view: 'collections', label: 'Collections' },
  { view: 'sharing', label: 'Shared', also: ['teams'] },
  { view: 'machines', label: 'Machines', also: ['onboarding'] },
  { view: 'settings', label: 'Settings' },
];

export interface AgentCount { source: string; label: string; count: number }

/** Whether a key press landed in something the reader is typing into. */
export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

/** A plain click on a link, as opposed to one meant for a new tab. */
export function isPlainClick(event: MouseEvent): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

/** Narrow enough that the sidebar is a drawer. Matches responsive.css. */
function drawerLayout(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 760px)').matches;
}

export function Shell({ view, user, children, onNavigate, search, sessionCount, memoryCount, agents = [], onAgent, onSignOut, projects = [], projectCount, onProject }: {
  /** The most recently active projects, for quick access. */
  projects?: ProjectLink[];
  /** Projects in the archive, shown beside the Projects destination. */
  projectCount?: number | undefined;
  /** Opens one project's page, by its address part. */
  onProject?: (slug: string) => void;
  view: ViewId;
  user: CurrentUser | null;
  children: ReactNode;
  onNavigate: (view: ViewId) => void;
  /**
   * The search box at the top of the sidebar. Cmd-K, Ctrl-K and / focus it.
   * Without it those keys open the Search page.
   */
  search?: ReactNode;
  /** Sessions in the archive, shown beside the Sessions destination. */
  sessionCount?: number;
  /** Memory files and saved facts, shown beside the Memory destination. */
  memoryCount?: number | undefined;
  /** Sessions per agent, as the machines report them. */
  agents?: AgentCount[];
  /** Shows the session list filtered to one agent. */
  onAgent?: (source: string) => void;
  /** Ends the sign-in on the server too, so this browser stops renewing it. */
  onSignOut?: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const drawer = useRef<HTMLElement>(null);
  const searchRequested = useRef(false);
  const drawerTrigger = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const panel = drawer.current;
    if (!menuOpen || !panel) return;
    const trigger = drawerTrigger.current;
    const media = window.matchMedia('(max-width: 760px)');
    const onResize = () => { if (!media.matches) setMenuOpen(false); };
    media.addEventListener('change', onResize);
    panel.scrollTop = 0;
    if (searchRequested.current) focusSearchBox();
    else panel.querySelector<HTMLElement>('.sidebar-close')?.focus();
    searchRequested.current = false;
    return () => {
      media.removeEventListener('change', onResize);
      if (trigger instanceof HTMLElement && media.matches) trigger.focus({ preventScroll: true });
    };
  }, [menuOpen]);
  // A result picked in the search box moves to another screen. The drawer
  // it was typed in closes with it.
  const [drawerView, setDrawerView] = useState(view);
  if (drawerView !== view) {
    setDrawerView(view);
    setMenuOpen(false);
  }

  // Puts focus in the search box, opening the drawer first on a narrow
  // window. Without a box the Search page stands in.
  const openSearch = useCallback(() => {
    if (!search) { onNavigate('search'); return; }
    if (drawerLayout() && !menuOpen) {
      drawerTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      searchRequested.current = true;
      setMenuOpen(true);
      return;
    }
    if (!focusSearchBox()) window.requestAnimationFrame(() => focusSearchBox());
  }, [onNavigate, search, menuOpen]);

  // Cmd-K, Ctrl-K, and / unless it is being typed, go to the search box
  // everywhere. A dialog keeps its keys.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const commandK = (event.metaKey || event.ctrlKey) && event.key.toLocaleLowerCase() === 'k';
      const slash = event.key === '/' && !event.metaKey && !event.ctrlKey && !isTyping(event.target);
      if (!commandK && !slash) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault();
      openSearch();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [openSearch]);

  const navigate = (next: ViewId) => {
    onNavigate(next);
    setMenuOpen(false);
  };

  return (
    <div className="app-shell">
      <a inert={menuOpen} className="skip-link" href="#main-content">Skip to content</a>
      <aside
        id="primary-navigation"
        ref={drawer}
        className={cn('sidebar', menuOpen && 'sidebar-open')}
        aria-label="Primary navigation"
        onKeyDown={(event) => {
          if (!menuOpen || event.defaultPrevented) return;
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setMenuOpen(false);
          }
          if (event.key !== 'Tab') return;
          const stops = [...event.currentTarget.querySelectorAll<HTMLElement>('a[href], button:enabled, input:enabled')]
            .filter((node) => node.tabIndex >= 0 && node.getClientRects().length > 0);
          const first = stops[0];
          const last = stops.at(-1);
          if (event.shiftKey ? event.target === first : event.target === last) {
            event.preventDefault();
            (event.shiftKey ? last : first)?.focus();
          }
        }}
      >
        <div className="sidebar-brand">
          <a href="/timeline" className="brand" aria-label="memoar, sessions" onClick={(event) => { if (isPlainClick(event)) { event.preventDefault(); navigate('timeline'); } }}>
            <Wordmark size={22} />
          </a>
          <IconButton className="sidebar-close" label="Close navigation" onClick={() => setMenuOpen(false)}>
            <X size={16} />
          </IconButton>
        </div>

        {search ?? (
          <button className="sidebar-search" type="button" aria-keyshortcuts="Meta+K Control+K" onClick={openSearch}>
            <span>Search or jump to</span>
            <kbd aria-hidden="true">{shortcutLabel('K')}</kbd>
          </button>
        )}

        <nav className="sidebar-nav" aria-label="Sections">
          {NAV.map((item) => {
            const active = view === item.view || (item.also?.includes(view) ?? false);
            return (
              <a
                key={item.view}
                href={pathForRoute({ view: item.view })}
                className={cn('nav-item', active && 'nav-item-active')}
                aria-current={active ? 'page' : undefined}
                onClick={(event) => {
                  if (!isPlainClick(event)) return;
                  event.preventDefault();
                  navigate(item.view);
                }}
              >
                {item.label}
                {/* Outside the link's name, so it stays "Sessions". */}
                {item.view === 'timeline' && sessionCount ? <span className="nav-count" aria-hidden="true">{sessionCount.toLocaleString('en')}</span> : null}
                {item.view === 'projects' && projectCount ? <span className="nav-count" aria-hidden="true">{projectCount.toLocaleString('en')}</span> : null}
                {item.view === 'memory' && memoryCount ? <span className="nav-count" aria-hidden="true">{memoryCount.toLocaleString('en')}</span> : null}
              </a>
            );
          })}
        </nav>

        {projects.length > 0 ? (
          <section className="sidebar-agents" aria-labelledby="sidebar-projects-heading">
            <h2 id="sidebar-projects-heading">Projects</h2>
            {projects.map((project) => (
              <button key={project.key} type="button" className="agent-row" title={displayFolder(project.key)} onClick={() => { setMenuOpen(false); onProject?.(project.slug); }} aria-label={`Open project ${displayFolder(project.name)}`}>
                <FolderGit2 size={13} className="project-row-icon" aria-hidden="true" />
                <span className="agent-row-label">{displayFolder(project.name)}</span>
                <span className="agent-row-count">{project.count.toLocaleString('en')}</span>
              </button>
            ))}
            <button type="button" className="agent-row sidebar-more" onClick={() => navigate('projects')}>All projects</button>
          </section>
        ) : null}

        {agents.length > 0 ? (
          <section className="sidebar-agents" aria-labelledby="sidebar-agents-heading">
            <h2 id="sidebar-agents-heading">Agents</h2>
            {agents.map((agent) => (
              <button key={agent.source} type="button" className="agent-row" onClick={() => { setMenuOpen(false); onAgent?.(agent.source); }} aria-label={`Show ${agent.label} sessions`}>
                <AgentDot source={agent.source} />
                <span className="agent-row-label">{agent.label}</span>
                <span className="agent-row-count">{agent.count.toLocaleString('en')}</span>
              </button>
            ))}
          </section>
        ) : null}

        <div className="sidebar-foot">
          <Endorsement />
          {/* One line: who is signed in, and a menu. An account whose display
              name is its email shows it once. */}
          <Menu
            label="Account"
            up
            triggerClassName="account-button"
            trigger={<><span className="ellipsis">{user?.displayName ?? 'Not signed in'}</span><ChevronsUpDown size={13} aria-hidden="true" /></>}
            header={user && user.email !== user.displayName ? user.email : null}
            items={[
              { label: 'Settings', onSelect: () => navigate('settings') },
              { label: user ? 'Switch account' : 'Sign in', onSelect: () => navigate('signin') },
              ...(user && onSignOut ? [{ label: 'Sign out', onSelect: onSignOut }] : []),
            ]}
          />
        </div>
      </aside>

      {menuOpen ? <button className="mobile-scrim" type="button" tabIndex={-1} aria-hidden="true" onClick={() => setMenuOpen(false)} /> : null}

      <div inert={menuOpen} className="workspace-shell">
        <header className="topbar">
          <IconButton className="menu-button" label="Open navigation" aria-expanded={menuOpen} aria-controls="primary-navigation" onClick={(event) => { drawerTrigger.current = event.currentTarget; setMenuOpen(true); }}>
            <MenuIcon size={18} />
          </IconButton>
          <Wordmark size={20} />
          <IconButton className="topbar-search" label="Search or jump to" onClick={openSearch}>
            <Search size={17} />
          </IconButton>
        </header>
        <main id="main-content" tabIndex={-1} className="main-content">{children}</main>
      </div>
    </div>
  );
}
