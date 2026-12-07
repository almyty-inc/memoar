import type { AuthMethods } from './contracts';
import { BrowserSession } from './browser-session';
import { MemoarApiError, problemError, unreachableError } from './errors';

/** How long one request may take. Ten seconds aborted sign-in on a slow
    connection where each request took five to eight. */
const REQUEST_TIMEOUT_MS = 20_000;
import type { CurrentUser } from '../types';

/** Where to land after a provider sign-in, for the length of one tab. */
const RETURN_TO_KEY = 'memoar.return-to';

/**
 * How long before the access token runs out the client renews it. A minute
 * more than the expiry warning, so a sign-in that can be renewed never shows
 * the warning at all.
 */
export const REFRESH_LEAD_MS = 6 * 60 * 1000;

/** Requests whose 401 is an answer about credentials, not a session that ran out. */
const CREDENTIAL_PATHS = ['/auth/login', '/auth/register', '/auth/refresh'];

type SignedIn = { accessToken: string; expiresAt: string; user: CurrentUser };

export class ApiClientCore {
  private readonly baseUrl: string;
  private readonly session: BrowserSession;
  /** The refresh in flight, so concurrent requests share one rather than racing. */
  private refreshing: Promise<boolean> | null = null;
  private refreshTimer: number | null = null;

  constructor(baseUrl: string, token: string | null = null) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.session = new BrowserSession(token);
    this.scheduleRefresh();
  }

  get configured(): boolean {
    return this.baseUrl.length > 0;
  }

  /**
   * Refuses to answer without an archive to ask. There is no substitute for it:
   * an unconfigured endpoint is an error, never sample data.
   */
  protected requireArchive(): void {
    if (!this.configured) throw new MemoarApiError(0, 'No archive endpoint is configured for this build (VITE_API_URL).');
  }

  /** The endpoint an agent on a machine has to be pointed at. */
  get endpoint(): string {
    return this.baseUrl;
  }

  /**
   * Signed in, or able to sign back in without asking: a new tab of a kept
   * sign-in has no access token yet, and its first request renews one.
   */
  get authenticated(): boolean {
    return this.session.liveToken() !== null || this.session.canRefresh;
  }

  /** Whether this browser holds a refresh cookie the client can still use. */
  get canRefresh(): boolean {
    return this.session.canRefresh;
  }

  /**
   * When the current access token stops being accepted, in epoch milliseconds,
   * or null when there is none or it carries no expiry.
   *
   * With a refresh cookie this moment passes unnoticed: the client renews the
   * token first. Without one it is when the reader has to sign in again.
   */
  get expiresAt(): number | null {
    if (this.session.liveToken() === null) return null;
    const at = this.session.read()?.expiresAt;
    if (!at) return null;
    const value = new Date(at).valueOf();
    return Number.isFinite(value) ? value : null;
  }

  get mcpEndpoint(): string {
    return `${this.baseUrl.replace(/\/v1$/, '')}/mcp`;
  }

  setAccessToken(token: string, expiresAt: string): void {
    this.session.setToken(token, expiresAt);
    this.scheduleRefresh();
  }

  /** Forgets this sign-in on this side: the token, and the hint that a refresh cookie exists. */
  clearSession(): void {
    this.session.dropToken();
    this.session.forgetRefresh();
    if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
  }

  /**
   * Exchanges the refresh cookie for a new access token. One exchange at a
   * time: every caller waiting on a refresh shares the one in flight, because
   * a second exchange presenting the same cookie would look like replay.
   */
  refreshSession(): Promise<boolean> {
    if (!this.configured || !this.session.canRefresh) return Promise.resolve(false);
    this.refreshing ??= this.exchangeRefreshCookie().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  private async exchangeRefreshCookie(): Promise<boolean> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/auth/refresh`, {
        method: 'POST', credentials: 'include', headers: { Accept: 'application/json' },
      });
    } catch {
      // Offline for a moment says nothing about the sign-in. Keep the hint.
      return false;
    }
    if (!response.ok) {
      // Refused: this sign-in has ended. Anything else may pass.
      if (response.status === 401) this.session.forgetRefresh();
      return false;
    }
    const granted = (await response.json()) as { accessToken: string; expiresAt: string };
    this.setAccessToken(granted.accessToken, granted.expiresAt);
    return true;
  }

  /** Renews the token a little before it runs out, so no request has to wait for it. */
  private scheduleRefresh(): void {
    if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    const expiresAt = this.expiresAt;
    if (expiresAt === null || !this.session.canRefresh) return;
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = null;
      void this.refreshSession();
    }, Math.max(0, expiresAt - Date.now() - REFRESH_LEAD_MS));
  }

  /** A token good for at least the length of a request, renewed first if it is not. */
  private async usableToken(): Promise<string | null> {
    const expiresAt = this.expiresAt;
    const nearlyOut = expiresAt === null || expiresAt - Date.now() < REQUEST_TIMEOUT_MS;
    if (nearlyOut && this.session.canRefresh) await this.refreshSession();
    return this.session.liveToken();
  }

  /**
   * One authenticated fetch. Kept separate from request() so responses that are
   * not JSON — an export download, for one — can be read without pretending to
   * be, while still sharing the token, timeout and 401 handling.
   *
   * A 401 is answered by renewing the token once and sending the request again.
   * Only when that is impossible is the reader asked to sign in.
   */
  protected async fetchWithAuth(path: string, init?: RequestInit, retried = false): Promise<Response> {
    this.requireArchive();
    const credentialRequest = CREDENTIAL_PATHS.some((prefix) => path.startsWith(prefix));
    const token = credentialRequest ? this.session.liveToken() : await this.usableToken();
    const controller = new AbortController();
    let timedOut = false;
    const timer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, REQUEST_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          ...(typeof init?.body === 'string' ? { 'Content-Type': 'application/json' } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...init?.headers,
        },
      });
    } catch {
      // No response at all: the timer fired or the network failed.
      throw unreachableError(this.baseUrl, timedOut);
    } finally {
      window.clearTimeout(timer);
    }
    if (response.status !== 401) return response;
    if (!credentialRequest && !retried) {
      this.session.dropToken();
      if (await this.refreshSession()) return this.fetchWithAuth(path, init, true);
    }
    this.clearSession();
    window.dispatchEvent(new CustomEvent('memoar:unauthorized'));
    return response;
  }

  protected async request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await this.fetchWithAuth(path, init);
    if (!response.ok) throw await problemError(response);
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  /** What this deployment accepts, so the page offers only what works. */
  async authMethods(): Promise<AuthMethods> {
    return this.request<AuthMethods>('/auth/methods');
  }

  /**
   * Signs in with a password, or creates the account and signs it in. Sent
   * with credentials, so the browser keeps the refresh cookie the answer sets.
   */
  private async startSession(path: '/auth/login' | '/auth/register', email: string, password: string, staySignedIn: boolean): Promise<CurrentUser> {
    const result = await this.request<SignedIn>(path, {
      method: 'POST',
      credentials: 'include',
      body: JSON.stringify({ email, password, staySignedIn }),
    });
    this.session.rememberRefresh(staySignedIn);
    this.setAccessToken(result.accessToken, result.expiresAt);
    return result.user;
  }

  /** Creates the account and signs it in: one form, not two. */
  register(email: string, password: string, staySignedIn = true): Promise<CurrentUser> {
    return this.startSession('/auth/register', email, password, staySignedIn);
  }

  login(email: string, password: string, staySignedIn = true): Promise<CurrentUser> {
    return this.startSession('/auth/login', email, password, staySignedIn);
  }

  /**
   * Signs out on the server as well as here: the access token stops working,
   * and so does the refresh cookie, which the response clears.
   */
  async logout(): Promise<void> {
    try {
      if (this.configured) await this.request<undefined>('/auth/logout', { method: 'POST', credentials: 'include' });
    } finally {
      this.clearSession();
    }
  }

  /**
   * Who is signed in, according to the server. A reload keeps the token but not
   * the login response, so the identity is re-fetched rather than cached and
   * re-displayed without any way to verify it is still true.
   */
  currentUser(): Promise<CurrentUser> {
    return this.request<CurrentUser>('/auth/me');
  }

  /**
   * Replaces the password. The server ends every other session of the account
   * and keeps this one, so the stored token stays valid.
   */
  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    await this.request<undefined>('/auth/password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
  }

  /**
   * Leaves for the provider. `returnTo` is where to land once back, kept in
   * this tab because the provider returns to the web app's root and a page the
   * reader was sent to, such as /device?code=, would otherwise be lost.
   */
  beginOAuth(provider: 'github' | 'google', returnTo?: string, staySignedIn = true): void {
    if (returnTo) window.sessionStorage.setItem(RETURN_TO_KEY, returnTo);
    else window.sessionStorage.removeItem(RETURN_TO_KEY);
    this.session.rememberRefresh(staySignedIn);
    window.location.assign(`${this.baseUrl}/auth/oauth/${provider}?staySignedIn=${String(staySignedIn)}`);
  }

  consumeOAuthCallback(): boolean {
    if (!window.location.hash.startsWith('#access_token=')) return false;
    const parameters = new URLSearchParams(window.location.hash.slice(1));
    const token = parameters.get('access_token');
    const expiresAt = parameters.get('expires_at');
    if (!token || !expiresAt || !Number.isFinite(new Date(expiresAt).valueOf())) return false;
    this.setAccessToken(token, expiresAt);
    const returnTo = window.sessionStorage.getItem(RETURN_TO_KEY);
    window.sessionStorage.removeItem(RETURN_TO_KEY);
    // A path on this origin only: anything else would make the sign-in a way
    // to send somebody to another site.
    const local = returnTo && /^\/(?![/\\])/u.test(returnTo) ? returnTo : null;
    window.history.replaceState(
      null,
      '',
      local ?? `${window.location.pathname}${window.location.search}#/timeline`,
    );
    return true;
  }
}
