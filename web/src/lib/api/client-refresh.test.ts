import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientCore, REFRESH_LEAD_MS } from './client-core';

/**
 * Staying signed in.
 *
 * A browser sign-in was a one-hour token that nothing renewed, so the app asked
 * for the password again every hour. The client now trades the refresh cookie
 * for a new token before the old one runs out, and once more on a 401, and
 * asks the reader to sign in only when that is refused.
 */
const BASE = 'https://api.memoar.test/v1';
const USER = { id: 'u1', email: 'ada@example.test', displayName: 'Ada', hasPassword: true };
const HOUR = 60 * 60 * 1000;

class Client extends ApiClientCore {}

interface Call { url: string; init: RequestInit | undefined }

function json(status: number, body: unknown): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function inAnHour(): string {
  return new Date(Date.now() + HOUR).toISOString();
}

/** A fetch that answers by path, in order, and records what it was asked. */
function server(routes: Record<string, Array<() => Response>>): { calls: Call[] } {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const path = url.slice(BASE.length).split('?')[0]!;
    const answer = routes[path]?.shift();
    if (!answer) throw new Error(`unexpected request to ${path}`);
    return Promise.resolve(answer());
  }));
  return { calls };
}

function bearer(call: Call | undefined): string | undefined {
  return (call?.init?.headers as Record<string, string> | undefined)?.Authorization;
}

const refreshes = (calls: Call[]) => calls.filter((call) => call.url.endsWith('/auth/refresh'));

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('signing in', () => {
  it('asks for the refresh cookie and remembers a kept sign-in across tabs', async () => {
    const { calls } = server({ '/auth/login': [() => json(200, { accessToken: 'a1', expiresAt: inAnHour(), user: USER })] });
    const client = new Client(BASE);

    await client.login('ada@example.test', 'a-password', true);

    expect(calls[0]!.init?.credentials).toBe('include');
    expect(JSON.parse(calls[0]!.init?.body as string)).toMatchObject({ staySignedIn: true });
    expect(window.localStorage.getItem('memoar.refresh')).not.toBeNull();
    expect(client.canRefresh).toBe(true);
  });

  it('keeps a sign-in that is not to be kept in this tab only', async () => {
    server({ '/auth/login': [() => json(200, { accessToken: 'a1', expiresAt: inAnHour(), user: USER })] });
    await new Client(BASE).login('ada@example.test', 'a-password', false);

    expect(window.localStorage.getItem('memoar.refresh')).toBeNull();
    expect(window.sessionStorage.getItem('memoar.refresh')).not.toBeNull();
  });
});

describe('renewing the token', () => {
  it('renews it silently before it runs out', async () => {
    vi.useFakeTimers();
    const { calls } = server({
      '/auth/login': [() => json(200, { accessToken: 'a1', expiresAt: inAnHour(), user: USER })],
      '/auth/refresh': [() => json(200, { accessToken: 'a2', expiresAt: inAnHour() })],
      '/auth/me': [() => json(200, USER)],
    });
    const client = new Client(BASE);
    await client.login('ada@example.test', 'a-password');

    await vi.advanceTimersByTimeAsync(HOUR - REFRESH_LEAD_MS + 1_000);

    expect(refreshes(calls)).toHaveLength(1);
    expect(refreshes(calls)[0]!.init?.credentials).toBe('include');
    await client.currentUser();
    expect(bearer(calls.at(-1))).toBe('Bearer a2');
  });

  it('renews on a 401 and sends the request again, once, without asking anybody to sign in', async () => {
    const { calls } = server({
      '/auth/login': [() => json(200, { accessToken: 'a1', expiresAt: inAnHour(), user: USER })],
      '/auth/me': [() => json(401, { code: 'unauthorized' }), () => json(200, USER)],
      '/auth/refresh': [() => json(200, { accessToken: 'a2', expiresAt: inAnHour() })],
    });
    const client = new Client(BASE);
    await client.login('ada@example.test', 'a-password');
    const unauthorized = vi.fn();
    window.addEventListener('memoar:unauthorized', unauthorized);

    expect(await client.currentUser()).toEqual(USER);

    window.removeEventListener('memoar:unauthorized', unauthorized);
    const asked = calls.filter((call) => call.url.endsWith('/auth/me'));
    expect(asked.map(bearer)).toEqual(['Bearer a1', 'Bearer a2']);
    expect(unauthorized).not.toHaveBeenCalled();
  });

  it('asks the reader to sign in only when the renewal is refused', async () => {
    server({
      '/auth/login': [() => json(200, { accessToken: 'a1', expiresAt: inAnHour(), user: USER })],
      '/auth/me': [() => json(401, { code: 'unauthorized' })],
      '/auth/refresh': [() => json(401, { code: 'refresh_rejected' })],
    });
    const client = new Client(BASE);
    await client.login('ada@example.test', 'a-password');
    const unauthorized = vi.fn();
    window.addEventListener('memoar:unauthorized', unauthorized);

    await expect(client.currentUser()).rejects.toMatchObject({ status: 401 });

    window.removeEventListener('memoar:unauthorized', unauthorized);
    expect(unauthorized).toHaveBeenCalledTimes(1);
    expect(client.canRefresh).toBe(false);
    expect(client.authenticated).toBe(false);
  });

  it('shares one renewal between requests that need it at once', async () => {
    window.localStorage.setItem('memoar.refresh', 'kept');
    const { calls } = server({
      '/auth/refresh': [() => json(200, { accessToken: 'a2', expiresAt: inAnHour() })],
      '/auth/me': [() => json(200, USER), () => json(200, USER), () => json(200, USER)],
    });
    // A new tab of a kept sign-in: no token yet, and signed in all the same.
    const client = new Client(BASE);
    expect(client.authenticated).toBe(true);

    await Promise.all([client.currentUser(), client.currentUser(), client.currentUser()]);

    expect(refreshes(calls), 'two renewals of one cookie look like replay').toHaveLength(1);
    expect(calls.filter((call) => call.url.endsWith('/auth/me')).map(bearer)).toEqual(['Bearer a2', 'Bearer a2', 'Bearer a2']);
  });

  it('does not try to renew a password the server just refused', async () => {
    window.localStorage.setItem('memoar.refresh', 'kept');
    const { calls } = server({ '/auth/login': [() => json(401, { code: 'invalid_credentials' })] });

    await expect(new Client(BASE).login('ada@example.test', 'wrong-password')).rejects.toMatchObject({ status: 401 });

    expect(refreshes(calls)).toHaveLength(0);
  });
});

describe('signing out', () => {
  it('revokes on the server with the cookie, and forgets the sign-in here', async () => {
    const { calls } = server({
      '/auth/login': [() => json(200, { accessToken: 'a1', expiresAt: inAnHour(), user: USER })],
      '/auth/logout': [() => json(204, null)],
    });
    const client = new Client(BASE);
    await client.login('ada@example.test', 'a-password');

    await client.logout();

    const logout = calls.find((call) => call.url.endsWith('/auth/logout'));
    expect(logout?.init?.method).toBe('POST');
    expect(logout?.init?.credentials).toBe('include');
    expect(bearer(logout)).toBe('Bearer a1');
    expect(client.authenticated).toBe(false);
    expect(client.canRefresh).toBe(false);
  });
});
