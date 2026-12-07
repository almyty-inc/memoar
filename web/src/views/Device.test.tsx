import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { DeviceView } from './Device';
import { MemoarApiError, memoarApi, type DeviceSignIn } from '../lib/api';
import type { DashboardState } from '../lib/types';

/**
 * Approving a `memoar login` from the browser.
 *
 * The terminal prints a code and opens /device?code=. The page shows the code
 * again so it can be compared, and says plainly what to do when the code is
 * wrong, expired or already used.
 */
const WAITING: DeviceSignIn = {
  userCode: 'BCDF-GHJK', clientName: 'ada-laptop', createdAt: '2026-12-06T10:00:00.000Z', expiresAt: '2026-12-06T10:10:00.000Z',
};

function refused(status: number, code: string): MemoarApiError {
  return new MemoarApiError(status, 'server wording', { code });
}

beforeEach(() => { vi.restoreAllMocks(); });

describe('a code from the terminal', () => {
  it('asks whether to sign that computer in, showing the code to compare', async () => {
    const lookup = vi.spyOn(memoarApi, 'describeDeviceSignIn').mockResolvedValue(WAITING);
    render(<DeviceView initialCode="BCDF-GHJK" />);

    expect(await screen.findByRole('heading', { name: 'Sign in memoar CLI on ada-laptop?' })).toBeInTheDocument();
    expect(screen.getByLabelText('Code')).toHaveTextContent('BCDF-GHJK');
    expect(lookup).toHaveBeenCalledWith('BCDF-GHJK');
  });

  it('approves it and sends the reader back to the terminal', async () => {
    vi.spyOn(memoarApi, 'describeDeviceSignIn').mockResolvedValue(WAITING);
    const decide = vi.spyOn(memoarApi, 'decideDeviceSignIn').mockResolvedValue(undefined);
    render(<DeviceView initialCode="BCDF-GHJK" />);

    await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));

    expect(decide).toHaveBeenCalledWith('BCDF-GHJK', true);
    expect(await screen.findByText('You can close this tab and return to your terminal.')).toBeInTheDocument();
  });

  it('denies it', async () => {
    vi.spyOn(memoarApi, 'describeDeviceSignIn').mockResolvedValue(WAITING);
    const decide = vi.spyOn(memoarApi, 'decideDeviceSignIn').mockResolvedValue(undefined);
    render(<DeviceView initialCode="BCDF-GHJK" />);

    await userEvent.click(await screen.findByRole('button', { name: 'Deny' }));

    expect(decide).toHaveBeenCalledWith('BCDF-GHJK', false);
    expect(await screen.findByRole('heading', { name: 'Sign-in denied' })).toBeInTheDocument();
  });

  it('says who the terminal will be signed in as', async () => {
    vi.spyOn(memoarApi, 'describeDeviceSignIn').mockResolvedValue(WAITING);
    render(<DeviceView initialCode="BCDF-GHJK" user={{ id: 'u', email: 'ada@example.test', displayName: 'Ada', hasPassword: true }} />);
    expect(await screen.findByText('Signed in as ada@example.test')).toBeInTheDocument();
  });
});

describe('a page opened without a code', () => {
  it('lets the reader type the code', async () => {
    const lookup = vi.spyOn(memoarApi, 'describeDeviceSignIn').mockResolvedValue(WAITING);
    render(<DeviceView />);

    await userEvent.type(screen.getByLabelText('The code in your terminal'), 'bcdf ghjk');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));

    expect(lookup).toHaveBeenCalledWith('bcdf ghjk');
    expect(await screen.findByRole('heading', { name: 'Sign in memoar CLI on ada-laptop?' })).toBeInTheDocument();
  });
});

describe('a code that does not work', () => {
  it.each([
    ['device_code_unknown', 'No sign-in is waiting for that code. Check it against the one in your terminal.'],
    ['device_code_expired', 'That code has expired. Run memoar login again for a new one.'],
    ['device_code_used', 'That code has already been used. Run memoar login again if your terminal is still waiting.'],
  ])('says so in a sentence (%s) and leaves the code editable', async (code, sentence) => {
    vi.spyOn(memoarApi, 'describeDeviceSignIn').mockRejectedValue(refused(code === 'device_code_used' ? 409 : 404, code));
    render(<DeviceView initialCode="BCDF-GHJK" />);

    expect(await screen.findByRole('alert')).toHaveTextContent(sentence);
    const field = screen.getByLabelText('The code in your terminal');
    expect(field).toHaveValue('BCDF-GHJK');
    expect(field).not.toHaveAttribute('readonly');
  });

  it('goes back to the code when it expires while the question is up', async () => {
    vi.spyOn(memoarApi, 'describeDeviceSignIn').mockResolvedValue(WAITING);
    vi.spyOn(memoarApi, 'decideDeviceSignIn').mockRejectedValue(refused(404, 'device_code_expired'));
    render(<DeviceView initialCode="BCDF-GHJK" />);

    await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('That code has expired.');
    expect(screen.getByLabelText('The code in your terminal')).toBeInTheDocument();
  });

  it('keeps the question up when the archive could not be reached', async () => {
    vi.spyOn(memoarApi, 'describeDeviceSignIn').mockResolvedValue(WAITING);
    vi.spyOn(memoarApi, 'decideDeviceSignIn').mockRejectedValue(new MemoarApiError(0, 'Cannot reach the archive at api.memoar.test.', { code: 'unreachable' }));
    render(<DeviceView initialCode="BCDF-GHJK" />);

    await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Cannot reach the archive');
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled();
  });
});

describe('arriving signed out', () => {
  const EMPTY: DashboardState = {
    timeline: [], archivedSessions: 0, collections: [], grants: [], transfers: [], machines: [], apiKeys: [],
  };

  beforeEach(() => {
    window.sessionStorage.clear();
    // A build with no archive endpoint has nobody to sign in, so the app
    // treats it as signed in. These need one that asks.
    vi.spyOn(memoarApi, 'configured', 'get').mockReturnValue(true);
    vi.spyOn(memoarApi, 'loadDashboard').mockResolvedValue(EMPTY);
    vi.spyOn(memoarApi, 'authMethods').mockResolvedValue({ password: true, signup: 'closed', oauth: ['github'] });
  });

  afterEach(() => {
    memoarApi.clearSession();
    window.history.replaceState(null, '', '/');
  });

  it('signs in first and comes back with the code kept', async () => {
    window.history.replaceState(null, '', '/device?code=BCDF-GHJK');
    vi.spyOn(memoarApi, 'login').mockImplementation(() => {
      memoarApi.setAccessToken('token', new Date(Date.now() + 3_600_000).toISOString());
      return Promise.resolve({ id: 'u', email: 'ada@example.test', displayName: 'Ada', hasPassword: true });
    });
    const lookup = vi.spyOn(memoarApi, 'describeDeviceSignIn').mockResolvedValue(WAITING);
    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/Email/u), 'ada@example.test');
    await userEvent.type(screen.getByLabelText(/Password/u), 'a-password-of-real-length');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('heading', { name: 'Sign in memoar CLI on ada-laptop?' })).toBeInTheDocument();
    expect(lookup).toHaveBeenCalledWith('BCDF-GHJK');
    expect(`${window.location.pathname}${window.location.search}`).toBe('/device?code=BCDF-GHJK');
  });

  it('asks a provider sign-in to come back to the code', async () => {
    window.history.replaceState(null, '', '/device?code=BCDF-GHJK');
    const begin = vi.spyOn(memoarApi, 'beginOAuth').mockImplementation(() => undefined);
    render(<App />);

    await userEvent.click(await screen.findByRole('button', { name: /Continue with GitHub/u }));

    expect(begin).toHaveBeenCalledWith('github', '/device?code=BCDF-GHJK', true);
  });

  it('lands there when the provider returns to the root', () => {
    window.sessionStorage.setItem('memoar.return-to', '/device?code=BCDF-GHJK');
    const expires = encodeURIComponent(new Date(Date.now() + 3_600_000).toISOString());
    window.history.replaceState(null, '', `/#access_token=token&expires_at=${expires}`);

    expect(memoarApi.consumeOAuthCallback()).toBe(true);

    expect(`${window.location.pathname}${window.location.search}`).toBe('/device?code=BCDF-GHJK');
    expect(window.sessionStorage.getItem('memoar.return-to')).toBeNull();
  });

  it('will not be sent to another site by a stored address', () => {
    window.sessionStorage.setItem('memoar.return-to', '//elsewhere.example/device');
    const expires = encodeURIComponent(new Date(Date.now() + 3_600_000).toISOString());
    window.history.replaceState(null, '', `/#access_token=token&expires_at=${expires}`);

    expect(memoarApi.consumeOAuthCallback()).toBe(true);

    expect(window.location.pathname).toBe('/');
    expect(window.location.hash).toBe('#/timeline');
  });
});
