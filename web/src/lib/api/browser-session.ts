/** This tab's access token. sessionStorage, so it ends with the tab. */
const SESSION_KEY = 'memoar.session';

/**
 * Whether this browser holds a refresh cookie worth presenting.
 *
 * The cookie itself is HttpOnly, so the page cannot see it. Without this the
 * app would ask /auth/refresh on every signed-out load and get a 401 each
 * time. A kept sign-in records it in localStorage, so a new tab finds it. A
 * sign-in that ends with the browser records it in sessionStorage only.
 */
const REFRESH_KEY = 'memoar.refresh';

export interface StoredSession {
  token: string;
  expiresAt: string | null;
}

function attempt<T>(action: () => T, fallback: T): T {
  try {
    return action();
  } catch {
    // Storage can be blocked or full. The session then lasts as long as the page.
    return fallback;
  }
}

/** Where the client keeps what it knows about this browser's sign-in. */
export class BrowserSession {
  private session: StoredSession | null;

  constructor(token: string | null) {
    this.session = token ? { token, expiresAt: null } : null;
  }

  /** The stored session, expired or not. */
  read(): StoredSession | null {
    if (!this.session) {
      const encoded = attempt(() => window.sessionStorage.getItem(SESSION_KEY), null);
      if (encoded) {
        try {
          const value = JSON.parse(encoded) as StoredSession;
          if (typeof value.token === 'string') this.session = value;
        } catch {
          attempt(() => { window.sessionStorage.removeItem(SESSION_KEY); }, undefined);
        }
      }
    }
    return this.session;
  }

  /** The access token while it is still good, otherwise null. */
  liveToken(now = Date.now()): string | null {
    const session = this.read();
    if (!session) return null;
    if (session.expiresAt && new Date(session.expiresAt).valueOf() <= now) {
      this.dropToken();
      return null;
    }
    return session.token;
  }

  setToken(token: string, expiresAt: string): void {
    this.session = { token, expiresAt };
    attempt(() => { window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(this.session)); }, undefined);
  }

  /** Forgets the access token and keeps the refresh hint, so the next request can renew it. */
  dropToken(): void {
    this.session = null;
    attempt(() => { window.sessionStorage.removeItem(SESSION_KEY); }, undefined);
  }

  rememberRefresh(staySignedIn: boolean): void {
    this.forgetRefresh();
    const storage = staySignedIn ? 'localStorage' : 'sessionStorage';
    attempt(() => { window[storage].setItem(REFRESH_KEY, staySignedIn ? 'kept' : 'tab'); }, undefined);
  }

  forgetRefresh(): void {
    attempt(() => { window.localStorage.removeItem(REFRESH_KEY); }, undefined);
    attempt(() => { window.sessionStorage.removeItem(REFRESH_KEY); }, undefined);
  }

  get canRefresh(): boolean {
    return attempt(
      () => window.localStorage.getItem(REFRESH_KEY) !== null || window.sessionStorage.getItem(REFRESH_KEY) !== null,
      false,
    );
  }
}
