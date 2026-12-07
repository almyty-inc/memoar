import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { OAuthConsentView } from './OAuthConsent';
import { MemoarApiError, memoarApi, type OAuthConsentRequest } from '../lib/api';
import { pathForRoute, routeForPath } from '../lib/routes';
import type { DashboardState } from '../lib/types';

/**
 * Approving an MCP connector (claude.ai, ChatGPT) that asked for access.
 *
 * The server sends the browser to /oauth/consent?request=. The page says who
 * is asking, where the answer goes and what it may do, and sends the browser
 * back to the app with the server's answer either way.
 */
const ASKING: OAuthConsentRequest = {
  clientName: 'Claude', clientUri: 'https://claude.ai', redirectHost: 'claude.ai',
  scopes: ['mcp:use', 'archive:write'], expiresAt: '2026-12-07T10:10:00.000Z',
};

beforeEach(() => { vi.restoreAllMocks(); });

describe('the consent route', () => {
  it('keeps the request handle in the address', () => {
    expect(routeForPath('/oauth/consent', '?request=abc_123')).toEqual({ view: 'oauth-consent', oauthRequest: 'abc_123' });
    expect(pathForRoute({ view: 'oauth-consent', oauthRequest: 'abc_123' })).toBe('/oauth/consent?request=abc_123');
  });
});

describe('a pending request', () => {
  it('names the app, where the answer goes, and what it may do', async () => {
    const lookup = vi.spyOn(memoarApi, 'describeOAuthRequest').mockResolvedValue(ASKING);
    render(<OAuthConsentView handle="h-1" user={{ id: 'u', email: 'ada@example.test', displayName: 'Ada', hasPassword: true }} />);

    expect(await screen.findByRole('heading', { name: 'Connect Claude to memoar?' })).toBeInTheDocument();
    expect(lookup).toHaveBeenCalledWith('h-1');
    expect(screen.getByText('claude.ai', { selector: 'strong' })).toBeInTheDocument();
    const access = screen.getByRole('list', { name: 'Requested access' });
    expect(access).toHaveTextContent('Read your archived sessions and memory files');
    expect(access).toHaveTextContent('Save notes, annotations and collections to your archive');
    expect(screen.getByText('Signed in as ada@example.test')).toBeInTheDocument();
  });

  it('approves and sends the browser back to the app', async () => {
    vi.spyOn(memoarApi, 'describeOAuthRequest').mockResolvedValue(ASKING);
    const decide = vi.spyOn(memoarApi, 'decideOAuthRequest').mockResolvedValue({ redirectTo: 'https://claude.ai/cb?code=c&state=s' });
    const navigate = vi.fn();
    render(<OAuthConsentView handle="h-1" navigate={navigate} />);

    await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));

    expect(decide).toHaveBeenCalledWith('h-1', true);
    expect(navigate).toHaveBeenCalledWith('https://claude.ai/cb?code=c&state=s');
    expect(await screen.findByRole('heading', { name: 'App connected' })).toBeInTheDocument();
  });

  it('denies and still returns to the app, which learns it was refused', async () => {
    vi.spyOn(memoarApi, 'describeOAuthRequest').mockResolvedValue(ASKING);
    const decide = vi.spyOn(memoarApi, 'decideOAuthRequest').mockResolvedValue({ redirectTo: 'https://claude.ai/cb?error=access_denied' });
    const navigate = vi.fn();
    render(<OAuthConsentView handle="h-1" navigate={navigate} />);

    await userEvent.click(await screen.findByRole('button', { name: 'Deny' }));

    expect(decide).toHaveBeenCalledWith('h-1', false);
    expect(navigate).toHaveBeenCalledWith('https://claude.ai/cb?error=access_denied');
    expect(await screen.findByRole('heading', { name: 'Access denied' })).toBeInTheDocument();
  });

  it('keeps the question up when the archive could not be reached', async () => {
    vi.spyOn(memoarApi, 'describeOAuthRequest').mockResolvedValue(ASKING);
    vi.spyOn(memoarApi, 'decideOAuthRequest').mockRejectedValue(new MemoarApiError(0, 'Cannot reach the archive.', { code: 'unreachable' }));
    render(<OAuthConsentView handle="h-1" navigate={vi.fn()} />);

    await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Cannot reach the archive.');
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled();
  });
});

describe('a request that cannot be answered', () => {
  it.each([
    ['oauth_request_unknown', 404, 'No app is waiting for approval at this address.'],
    ['oauth_request_expired', 410, 'This request has expired.'],
    ['oauth_request_used', 409, 'This request was already answered.'],
  ])('says so (%s)', async (code, status, sentence) => {
    vi.spyOn(memoarApi, 'describeOAuthRequest').mockRejectedValue(new MemoarApiError(status, 'server wording', { code }));
    render(<OAuthConsentView handle="h-1" />);
    expect(await screen.findByRole('alert')).toHaveTextContent(sentence);
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it('says so when the address carries no request', () => {
    render(<OAuthConsentView />);
    expect(screen.getByRole('alert')).toHaveTextContent('No app is waiting for approval');
  });
});

describe('arriving signed out', () => {
  const EMPTY: DashboardState = {
    timeline: [], archivedSessions: 0, collections: [], grants: [], transfers: [], machines: [], apiKeys: [],
  };

  beforeEach(() => {
    window.sessionStorage.clear();
    vi.spyOn(memoarApi, 'configured', 'get').mockReturnValue(true);
    vi.spyOn(memoarApi, 'loadDashboard').mockResolvedValue(EMPTY);
    vi.spyOn(memoarApi, 'authMethods').mockResolvedValue({ password: true, signup: 'closed', oauth: ['github'] });
  });

  afterEach(() => {
    memoarApi.clearSession();
    window.history.replaceState(null, '', '/');
  });

  it('signs in first and comes back to the same request', async () => {
    window.history.replaceState(null, '', '/oauth/consent?request=h-1');
    vi.spyOn(memoarApi, 'login').mockImplementation(() => {
      memoarApi.setAccessToken('token', new Date(Date.now() + 3_600_000).toISOString());
      return Promise.resolve({ id: 'u', email: 'ada@example.test', displayName: 'Ada', hasPassword: true });
    });
    const lookup = vi.spyOn(memoarApi, 'describeOAuthRequest').mockResolvedValue(ASKING);
    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/Email/u), 'ada@example.test');
    await userEvent.type(screen.getByLabelText(/Password/u), 'a-password-of-real-length');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('heading', { name: 'Connect Claude to memoar?' })).toBeInTheDocument();
    expect(lookup).toHaveBeenCalledWith('h-1');
    expect(`${window.location.pathname}${window.location.search}`).toBe('/oauth/consent?request=h-1');
  });
});
