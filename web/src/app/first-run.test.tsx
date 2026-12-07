import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { memoarApi } from '../lib/api';
import type { DashboardState } from '../lib/types';

const EMPTY: DashboardState = {
  timeline: [], archivedSessions: 0, collections: [], grants: [], transfers: [], machines: [], apiKeys: [],
};

describe('the first screen of a new account', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/timeline');
    vi.spyOn(memoarApi, 'currentUser').mockRejectedValue(new Error('no identity'));
    vi.spyOn(memoarApi, 'getCapabilities').mockRejectedValue(new Error('offline'));
  });

  afterEach(() => { vi.restoreAllMocks(); });

  it('opens on get started rather than an empty session list', async () => {
    vi.spyOn(memoarApi, 'loadDashboard').mockResolvedValue(EMPTY);
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Get started', level: 1 })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/connect');
  });

  it('opens on sessions once the archive has some', async () => {
    vi.spyOn(memoarApi, 'loadDashboard').mockResolvedValue({ ...EMPTY, archivedSessions: 5 });
    render(<App />);
    expect(await screen.findByText('5 sessions')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/timeline');
    expect(screen.getByRole('status', { name: 'Finish setting up' })).toBeInTheDocument();
  });
});
