import { useCallback, useEffect, useMemo, useState } from 'react';
import { useOpenProject } from './app/project-nav';
import { useLiveRefresh } from './app/use-live-refresh';
import { useProjects } from './app/use-projects';
import { ProjectsRoute } from './views/projects/ProjectsRoute';
import { emptyConnectedDashboard, initialLocation, mergeTimelinePage, placeToReturnTo, routeFromLocation } from './app/bootstrap';
import { agentCounts, buildCommands, sidebarProjects } from './app/commands';
import { useMemoryCount } from './app/memory-count';
import { useSearchSources } from './app/search-sources';
import { useSessionCache } from './app/session-cache';
import { useExpiryWarning } from './app/session-expiry';
import { useFirstRunLanding } from './app/first-run';
import { SetupBanner } from './views/onboarding/SetupBanner';
import { CommandPalette } from './components/CommandPalette';
import { SessionExpiryBanner } from './components/SessionExpiryBanner';
import { Shell } from './components/Shell';
import { memoarApi } from './lib/api';
import type { CurrentUser, DashboardState, SessionSummary, ViewId } from './lib/types';
import { pathForRoute, routeForPath, type Route } from './lib/routes';
import type { TurnSpan } from './lib/turn-span';
import { ConnectionError } from './views/ConnectionError';
import { ConnectAgentsView } from './views/connect-agents/ConnectAgents';
import { DeviceView } from './views/Device';
import { OAuthConsentView } from './views/OAuthConsent';
import { MemoryView, SessionPane, preloadViews } from './app/lazy-views';
import { MachinesView } from './views/Machines';
import { NotFoundPage } from './views/NotFoundPage';
import { SignInView } from './views/Onboarding';
import { OnboardingView } from './views/OnboardingSteps';
import { SearchView } from './views/Search';
import { ListSkeleton } from './views/timeline/ListSkeleton';
import { SessionsSplit, TranscriptSkeleton, wideLayout } from './views/SessionsSplit';
import { CollectionsRoute, ImportRoute, SettingsRoute, SharingRoute } from './app/archive-routes';
import { TeamsView } from './views/Teams';
import { TimelineView } from './views/Timeline';

export function App() {
  const [start] = useState(() => initialLocation(!memoarApi.configured || memoarApi.authenticated));
  const [route, setRoute] = useState<Route>(start.route);
  const view = route.view;
  const [intended, setIntended] = useState<Route | null>(start.intended);
  const [dashboard, setDashboard] = useState<DashboardState>(emptyConnectedDashboard);
  const [loading, setLoading] = useState(() => !memoarApi.configured || memoarApi.authenticated);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const sessionCache = useSessionCache();
  // What the search box asked the Search page to look for, handed over once.
  const [searchSeed, setSearchSeed] = useState('');
  // An agent picked in the sidebar: the list remounts on it, filtered.
  const [agentFilter, setAgentFilter] = useState({ source: '', turn: 0 });
  const [user, setUser] = useState<CurrentUser | null>(null);
  // Stamped when the archive loads so views can do time maths without reading
  // the clock while rendering.
  const [loadedAt, setLoadedAt] = useState(0);
  // Null except in the last few minutes of a sign-in that cannot be renewed.
  // One with a refresh cookie is renewed before the warning would appear.
  const expiringIn = useExpiryWarning(memoarApi.canRefresh ? null : memoarApi.expiresAt);
  const memoryCount = useMemoryCount(user !== null && connectionError === null, route.view === 'memory');

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setConnectionError(null);
    try {
      setDashboard(await memoarApi.loadDashboard());
      setLoadedAt(Date.now());
    } catch (error) {
      setConnectionError(error instanceof Error ? error.message : 'Archive connection failed');
    } finally {
      setLoading(false);
    }
  }, []);

  // Get started asks every few seconds through refreshQuietly: a failed try waits for the next.
  const { notePageLoaded, refreshQuietly } = useLiveRefresh(setDashboard, setLoadedAt, user);
  // Projects are read again whenever the dashboard is, so counts stay current.
  const { projects, update: updateProject } = useProjects(!loading && memoarApi.authenticated, loadedAt);

  useEffect(() => {
    if (memoarApi.configured && !memoarApi.authenticated) return;
    let active = true;
    if (memoarApi.configured) {
      void memoarApi.currentUser().then((current) => { if (active) setUser(current); }).catch(() => {
        // Identity is not worth failing the whole archive over; the shell falls
        // back to showing no name rather than a name it cannot stand behind.
        if (active) setUser(null);
      });
    }
    void memoarApi.loadDashboard().then((nextDashboard) => {
      if (!active) return;
      setDashboard(nextDashboard);
      setLoadedAt(Date.now());
      setLoading(false);
      preloadViews();
    }).catch((error: unknown) => {
      if (!active) return;
      setConnectionError(error instanceof Error ? error.message : 'Archive connection failed');
      setLoading(false);
    });
    return () => { active = false; };
  }, []);

  /*
    Being asked to sign in again does not forget where you were.

    A token lives an hour. When the browser holds no refresh cookie, or the
    sign-in behind it has ended, this fires in the middle of whatever somebody
    was doing. It used to replace the screen with the sign-in
    form and remember nothing, which is how opening a form on one screen and
    coming back signed in on the timeline lost both.
  */
  const askToSignIn = useCallback(() => {
    // Read before the address is rewritten below: a state updater runs during
    // the render that follows, by which time the address says /login.
    const from = placeToReturnTo(routeFromLocation());
    setIntended((current) => current ?? from);
    setRoute({ view: 'signin' });
    window.history.replaceState(null, '', pathForRoute({ view: 'signin' }));
  }, []);

  useEffect(() => {
    window.addEventListener('memoar:unauthorized', askToSignIn);
    return () => {
      window.removeEventListener('memoar:unauthorized', askToSignIn);
    };
  }, [askToSignIn]);

  const go = useCallback((next: Route) => {
    setRoute(next);
    const path = pathForRoute(next);
    if (window.location.pathname !== path) window.history.pushState(null, '', path);
    if (next.view !== 'session') window.scrollTo({ top: 0 });
  }, []);

  const navigate = useCallback((next: ViewId) => { go({ view: next }); }, [go]);

  // Back and forward move between screens, which is what those buttons are for.
  useEffect(() => {
    const onPopState = () => { setRoute(routeForPath(window.location.pathname, window.location.search)); };

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // A project chip anywhere opens that project's page.
  useOpenProject(projects, useCallback((slug: string) => go({ view: 'project', project: slug }), [go]));

  const openSession = useCallback((session: SessionSummary) => {
    go({ view: 'session', sessionId: session.id });
  }, [go]);
  // A note, summary or fact opens its session at the turns it cites.
  const openSessionAt = useCallback((sessionId: string, turns?: TurnSpan) => {
    go({ view: 'session', sessionId, ...(turns ? { turns } : {}) });
  }, [go]);
  const searchSources = useSearchSources(user !== null && connectionError === null, openSession, navigate);

  // Moving through the list with j and k: the address follows the selection
  // without adding a history entry per keystroke.
  const selectSession = useCallback((session: SessionSummary) => {
    const next: Route = { view: 'session', sessionId: session.id };
    setRoute(next);
    window.history.replaceState(null, '', pathForRoute(next));
  }, []);

  /*
    The address says which session is open, and that is the only thing that
    fetches one, whether a row was chosen, a link was followed, or the page was
    reloaded. A transcript seen before, or prefetched, shows at once.
  */
  const allSessions = useMemo(() => dashboard.timeline.flatMap((group) => group.sessions), [dashboard.timeline]);
  // With room for both panes, the list opens with its newest session showing
  // rather than beside an empty pane. The address stays /timeline until the
  // reader picks one.
  const routeSessionId = route.view === 'session'
    ? route.sessionId
    : view === 'timeline' && wideLayout() ? allSessions[0]?.id : undefined;
  const { load: loadSession } = sessionCache;
  useEffect(() => {
    if (!routeSessionId || !memoarApi.authenticated) return undefined;
    let active = true;
    loadSession(routeSessionId).catch((error: unknown) => {
      if (active) setConnectionError(error instanceof Error ? error.message : 'Session could not be loaded');
    });
    return () => { active = false; };
  }, [routeSessionId, loadSession]);

  // Only the session the address names is shown, so moving between sessions
  // never renders the previous one under the new heading.
  const openDetail = sessionCache.peek(routeSessionId) ?? null;

  // Escape from a transcript: back to the list. Side by side the list is
  // already there, so focus goes to the selected row instead.
  const leaveSession = () => {
    if (!wideLayout()) { navigate('timeline'); return; }
    document.querySelector<HTMLElement>('.session-row.row-selected')?.focus();
  };

  useFirstRunLanding({
    ready: !loading && loadedAt > 0 && connectionError === null,
    view,
    empty: dashboard.archivedSessions === 0 && allSessions.length === 0,
    setRoute,
  });

  const openCollection = useCallback((collectionId: string) => { go({ view: 'collections', collectionId }); }, [go]);
  // Sessions were added from the list: the counts on the Collections page follow.
  const refreshCollections = useCallback(() => {
    void memoarApi.listCollections().then((collections) => setDashboard((current) => ({ ...current, collections }))).catch(() => undefined);
  }, []);

  const loadMoreTimeline = async () => {
    if (!dashboard.nextTimelineCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await memoarApi.loadTimelinePage(dashboard.nextTimelineCursor);
      notePageLoaded();
      setDashboard((current) => ({
        ...current,
        timeline: mergeTimelinePage(current.timeline, page.groups),
        nextTimelineCursor: page.nextCursor,
      }));
    } catch (error) {
      // Callers invoke this as `void onLoadMore()`, so a failure not caught
      // here would end the spinner and say nothing.
      setConnectionError(error instanceof Error ? error.message : 'More sessions could not be loaded');
    } finally {
      setLoadingMore(false);
    }
  };
  const signIn = async (email: string, password: string, staySignedIn: boolean) => {
    if (memoarApi.configured) setUser(await memoarApi.login(email, password, staySignedIn));
    await loadDashboard();
    go(intended ?? { view: 'timeline' });
  };

  // Revoked on the server whatever happens here, then back to the form.
  const signOut = () => {
    void memoarApi.logout().catch(() => undefined).finally(() => {
      setUser(null);
      setIntended(null);
      go({ view: 'signin' });
    });
  };

  const createAccount = async (email: string, password: string, staySignedIn: boolean) => {
    if (memoarApi.configured) setUser(await memoarApi.register(email, password, staySignedIn));
    await loadDashboard();
    // A new archive has nothing to return to, so it starts where it starts.
    navigate('timeline');
  };

  if (view === 'signin') {
    return (
      <SignInView
        onSignIn={signIn}
        onCreateAccount={createAccount}
        onOAuth={(provider, staySignedIn) => memoarApi.beginOAuth(provider, intended ? pathForRoute(intended) : undefined, staySignedIn)}
        creating={route.creating ?? false}
        onModeChange={(creating) => { go(creating ? { view: 'signin', creating: true } : { view: 'signin' }); }}
      />
    );
  }

  // Approving a terminal is one card, like signing in, and needs no archive loaded.
  if (view === 'device') return <DeviceView initialCode={route.deviceCode} user={user} />;
  if (view === 'oauth-consent') return <OAuthConsentView handle={route.oauthRequest} user={user} />;

  let content;
  if (connectionError) {
    content = (
      <ConnectionError connectionError={connectionError} loadDashboard={loadDashboard} />
    );
  } else if (view === 'search') {
    content = <SearchView key={searchSeed} initialQuery={searchSeed} onOpen={openSession} onOpenAt={openSessionAt} workspaces={[...new Set(allSessions.map((session) => session.workspace))]} />;
  } else if (view === 'projects' || view === 'project') {
    content = (
      <ProjectsRoute slug={view === 'project' ? route.project ?? '' : undefined} projects={projects} machines={dashboard.machines}
        onOpenProject={(slug) => go({ view: 'project', project: slug })} onAllProjects={() => navigate('projects')}
        onOpenSession={openSession} onOpenMemory={() => navigate('memory')} onUpdate={updateProject} />
    );
  } else if (view === 'collections') {
    content = <CollectionsRoute collectionId={route.collectionId} collections={dashboard.collections} machines={dashboard.machines} onOpen={openSession}
      onOpenCollection={openCollection} onAllCollections={() => navigate('collections')} setDashboard={setDashboard} />;
  } else if (view === 'memory') {
    content = <MemoryView machines={dashboard.machines} onOpenSession={openSessionAt} onConnectAgents={() => navigate('agents')} />;
  } else if (view === 'agents') {
    content = <ConnectAgentsView mcpEndpoint={memoarApi.mcpEndpoint} onMemory={() => navigate('memory')} onSettings={() => navigate('settings')} />;
  } else if (view === 'import') {
    content = <ImportRoute machines={dashboard.machines} onOpen={openSession} reload={loadDashboard} />;
  } else if (view === 'sharing') {
    content = <SharingRoute dashboard={dashboard} sessions={allSessions} asOf={loadedAt} reload={loadDashboard} navigate={navigate} />;
  } else if (view === 'teams') {
    content = <TeamsView user={user} />;
  } else if (view === 'machines') {
    content = <MachinesView machines={dashboard.machines} onConnect={() => navigate('onboarding')} />;
  } else if (view === 'settings') {
    content = <SettingsRoute dashboard={dashboard} user={user} reload={loadDashboard} setDashboard={setDashboard} />;
  } else if (view === 'not-found') {
    // The address is left as typed, so it can be corrected or reported.
    content = <NotFoundPage navigate={navigate} />;
  } else if (view === 'onboarding') {
    content = <OnboardingView machines={dashboard.machines} archived={dashboard.archivedSessions} onComplete={() => navigate('timeline')} onRefresh={refreshQuietly} onNavigate={navigate} />;
  } else {
    // Sessions, with or without one open: the list and the transcript side by side.
    content = (
      <SessionsSplit
        selected={routeSessionId !== undefined}
        list={loading && allSessions.length === 0 ? <ListSkeleton /> : (
          <TimelineView key={agentFilter.turn} initialSource={agentFilter.source || undefined} groups={dashboard.timeline} machines={dashboard.machines} archived={dashboard.archivedSessions} asOf={loadedAt} selectedId={routeSessionId} onOpen={openSession} onSelect={selectSession} onPrefetch={sessionCache.prefetch} onConnect={() => navigate('onboarding')} onImport={() => navigate('import')} projects={projects} hasMore={Boolean(dashboard.nextTimelineCursor)} loadingMore={loadingMore} onLoadMore={loadMoreTimeline} onCollectionsChanged={refreshCollections} onOpenCollection={openCollection}
            banner={<SetupBanner machines={dashboard.machines} archived={dashboard.archivedSessions} onOpen={() => navigate('onboarding')} />} />
        )}
        detail={openDetail ? (
          <SessionPane userId={user?.id} detail={openDetail} collections={dashboard.collections} machines={dashboard.machines} onBack={leaveSession} onChanged={() => void loadDashboard()}
            focusTurns={route.view === 'session' ? route.turns : undefined}
            onLoadMore={() => sessionCache.loadMore(openDetail.session.id)}
            onOpenSession={(sessionId) => go({ view: 'session', sessionId })}
            onDeleted={() => { sessionCache.drop(openDetail.session.id); void loadDashboard(); navigate('timeline'); }} />
        ) : <TranscriptSkeleton />}
      />
    );
  }

  const commands = buildCommands({
    sessions: allSessions,
    openSessionId: openDetail ? routeSessionId : undefined,
    navigate,
    openSession,
    searchFor: (query) => { setSearchSeed(query); navigate('search'); },
    projects,
    openProject: (slug) => go({ view: 'project', project: slug }),
  });

  return (
    <Shell view={view} user={user} onNavigate={navigate} search={<CommandPalette commands={commands} sources={searchSources} />} sessionCount={dashboard.archivedSessions} memoryCount={memoryCount} agents={agentCounts(dashboard.machines)}
      projects={sidebarProjects(projects)} projectCount={projects?.filter((project) => !project.hidden).length}
      onProject={(slug) => go({ view: 'project', project: slug })}
      onAgent={(source) => { setAgentFilter((current) => ({ source, turn: current.turn + 1 })); navigate('timeline'); }}
      onSignOut={signOut}>
      {expiringIn === null ? null : <SessionExpiryBanner msLeft={expiringIn} onSignIn={askToSignIn} />}
      {content}
    </Shell>
  );
}
