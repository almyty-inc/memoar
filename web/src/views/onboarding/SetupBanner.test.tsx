import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Machine } from '../../lib/types';
import { detectOs } from './detect-os';
import { SetupBanner } from './SetupBanner';
import { setupProgress } from './setup-progress';

const online: Machine = {
  id: 'm-1', name: 'laptop', platform: 'linux', status: 'online', lastSeenAt: null, agentVersion: '0.5.0',
  sources: [{ id: 'codex', label: 'Codex', enabled: true, sessionCount: 3, lastSyncAt: null, detected: true }],
};

afterEach(() => { window.localStorage.clear(); });

describe('setup progress', () => {
  it('is complete only with a computer checked in and a session', () => {
    expect(setupProgress([], 0).complete).toBe(false);
    expect(setupProgress([], 4).complete).toBe(false);
    expect(setupProgress([{ ...online, status: 'never_connected' }], 0)).toMatchObject({ installed: true, approved: null });
    expect(setupProgress([online], 0)).toMatchObject({ sessions: 3, agents: ['Codex'], complete: true });
  });
});

describe('detecting the visitor platform', () => {
  it('reads desktop platforms and skips phones', () => {
    expect(detectOs('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5)')).toBe('macos');
    expect(detectOs('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('windows');
    expect(detectOs('Mozilla/5.0 (X11; Linux x86_64)')).toBe('linux');
    expect(detectOs('Mozilla/5.0 (Linux; Android 14)')).toBeNull();
    expect(detectOs('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBeNull();
  });
});

describe('the finish setting up banner', () => {
  it('names the next step and leads to get started', () => {
    const onOpen = vi.fn();
    render(<SetupBanner machines={[]} archived={0} onOpen={onOpen} />);
    expect(screen.getByText(/0 of 3 steps done\. Install memoar/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Get started' }));
    expect(onOpen).toHaveBeenCalled();
  });

  it('is gone once setup is done', () => {
    render(<SetupBanner machines={[online]} archived={3} onOpen={vi.fn()} />);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('stays dismissed in this browser', () => {
    const { unmount } = render(<SetupBanner machines={[]} archived={0} onOpen={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('status')).toBeNull();
    unmount();
    render(<SetupBanner machines={[]} archived={0} onOpen={vi.fn()} />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
