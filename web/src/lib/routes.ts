import { formatTurnSpan, parseTurnSpan, type TurnSpan } from './turn-span';
import type { ViewId } from './types';

/**
 * Where each screen lives.
 *
 * These were fragments — `#/timeline`, `#/signin` — which never reach the
 * server, cannot be rendered ahead of time, and gave a session no address at
 * all: the opened session was held in memory, so a reload dropped you back to
 * the timeline and there was nothing to send anyone.
 */
const VIEW_PATHS: Readonly<Record<Exclude<ViewId, 'session' | 'project' | 'not-found'>, string>> = {
  timeline: '/timeline',
  projects: '/projects',
  search: '/search',
  collections: '/collections',
  import: '/import',
  sharing: '/sharing',
  teams: '/teams',
  machines: '/machines',
  memory: '/memory',
  agents: '/agents',
  settings: '/settings',
  onboarding: '/connect',
  signin: '/login',
  device: '/device',
  'oauth-consent': '/oauth/consent',
};

export interface Route {
  view: ViewId;
  /** Present on /sessions/:id, which is what makes a session linkable. */
  sessionId?: string;
  /**
   * Present on /sessions/:id?turns=3-5: the turns a note or fact cites, drawn
   * highlighted and scrolled to when the session opens.
   */
  turns?: TurnSpan;
  /** Present on /projects/:name: the project's name, or its key when names collide. */
  project?: string;
  /** Present on /collections/:id, one collection opened as a page. */
  collectionId?: string;
  /** /signup is the sign-in screen already switched to creating an account. */
  creating?: boolean;
  /**
   * The code `memoar login` printed, from /device?code=. Part of the route so
   * that signing in on the way keeps it.
   */
  deviceCode?: string;
  /**
   * The pending request an MCP connector started, from /oauth/consent?request=.
   * Part of the route so that signing in on the way keeps it.
   */
  oauthRequest?: string;
}

export const SIGN_UP_PATH = '/signup';

/**
 * The address of a view, for pushing onto history.
 *
 * `not-found` is never navigated to — it is only ever arrived at — so it has no
 * address to push; the address the reader typed stays where it is.
 */
export function pathForRoute(route: Route): string {
  if (route.view === 'session') {
    if (!route.sessionId) return VIEW_PATHS.timeline;
    return `/sessions/${route.sessionId}${route.turns ? `?turns=${formatTurnSpan(route.turns)}` : ''}`;
  }
  if (route.view === 'project') return route.project ? `${VIEW_PATHS.projects}/${encodeURIComponent(route.project)}` : VIEW_PATHS.projects;
  if (route.view === 'collections' && route.collectionId) return `${VIEW_PATHS.collections}/${encodeURIComponent(route.collectionId)}`;
  if (route.view === 'not-found') return window.location.pathname;
  if (route.view === 'signin' && route.creating) return SIGN_UP_PATH;
  if (route.view === 'device' && route.deviceCode) return `${VIEW_PATHS.device}?code=${encodeURIComponent(route.deviceCode)}`;
  if (route.view === 'oauth-consent' && route.oauthRequest) return `${VIEW_PATHS['oauth-consent']}?request=${encodeURIComponent(route.oauthRequest)}`;
  return VIEW_PATHS[route.view];
}

/**
 * The view at an address.
 *
 * An address with no screen behind it resolves to `not-found`, not to nothing:
 * every caller here used to fall back to the timeline, so a typo'd or
 * since-removed link rendered the archive under an address that did not name
 * it, with no sign anything had gone wrong.
 */
export function routeForPath(pathname: string, search = ''): Route {
  const path = pathname.replace(/\/+$/u, '') || '/';
  if (path === VIEW_PATHS.device) {
    const code = new URLSearchParams(search).get('code')?.trim();
    return code ? { view: 'device', deviceCode: code } : { view: 'device' };
  }
  if (path === VIEW_PATHS['oauth-consent']) {
    const request = new URLSearchParams(search).get('request')?.trim();
    return request ? { view: 'oauth-consent', oauthRequest: request } : { view: 'oauth-consent' };
  }
  // The overview dashboard is gone: the session list is the home screen, so a
  // bookmark to it lands there rather than on a 404.
  if (path === '/' || path === '/overview') return { view: 'timeline' };
  if (path === SIGN_UP_PATH) return { view: 'signin', creating: true };

  const session = /^\/sessions\/([^/]+)$/u.exec(path);
  if (session) {
    const turns = parseTurnSpan(new URLSearchParams(search).get('turns'));
    return { view: 'session', sessionId: decodeURIComponent(session[1]!), ...(turns ? { turns } : {}) };
  }
  const project = /^\/projects\/([^/]+)$/u.exec(path);
  if (project) return { view: 'project', project: decodeURIComponent(project[1]!) };

  const collection = /^\/collections\/([^/]+)$/u.exec(path);
  if (collection) return { view: 'collections', collectionId: decodeURIComponent(collection[1]!) };

  const entry = Object.entries(VIEW_PATHS).find(([, value]) => value === path);
  return entry ? { view: entry[0] as ViewId } : { view: 'not-found' };
}


/**
 * The address that replaces an old `#/…` link.
 *
 * Bookmarks and anything already shared keep working; the fragment is rewritten
 * once, on arrival, and never written again.
 */
export function pathForLegacyHash(hash: string): string | null {
  const candidate = hash.replace(/^#\/?/u, '').split('/')[0];
  if (!candidate) return null;
  if (candidate === 'session') return VIEW_PATHS.timeline;
  return Object.hasOwn(VIEW_PATHS, candidate) ? VIEW_PATHS[candidate as keyof typeof VIEW_PATHS] : null;

}
