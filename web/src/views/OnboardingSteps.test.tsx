import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { OnboardingView } from './OnboardingSteps';
import type { Machine } from '../lib/types';
import { memoarApi } from '../lib/api';

function machine(overrides: Partial<Machine> = {}): Machine {
  return {
    id: 'm-1',
    name: 'workstation',
    platform: 'darwin',
    status: 'online',
    lastSeenAt: null,
    agentVersion: '0.3.0',
    sources: [
      { id: 'claude-code', label: 'Claude Code', enabled: true, state: 'synced', sessionCount: 12, lastSyncAt: null, detected: true },
      { id: 'codex', label: 'Codex', enabled: false, state: 'disabled', sessionCount: 0, lastSyncAt: null, detected: true },
      { id: 'cursor', label: 'Cursor', enabled: false, sessionCount: 0, lastSyncAt: null, detected: false },
    ],
    ...overrides,
  };
}

function page(machines: Machine[] = [], archived = 0, onRefresh: () => Promise<void> = () => Promise.resolve()) {
  return render(<OnboardingView machines={machines} archived={archived} onComplete={vi.fn()} onRefresh={onRefresh} onNavigate={vi.fn()} />);
}

function step(name: RegExp) {
  const heading = screen.getByRole('heading', { name });
  return heading.closest('li')!;
}

describe('get started', () => {
  it('gives commands the agent actually has', () => {
    page();
    expect(screen.getByText(/^npx memoar login/)).toBeInTheDocument();
    expect(screen.getByText('npx memoar service install')).toBeInTheDocument();
    expect(screen.queryByText(/npx memoar connect/)).not.toBeInTheDocument();
  });

  it('offers the desktop app for the version this archive runs', async () => {
    vi.spyOn(memoarApi, 'getCapabilities').mockResolvedValue({
      contractVersion: '0.5.2', connectors: [], connectorCount: 0, uploadFormats: [],
    });
    page();

    const mac = await screen.findByRole('link', { name: /macOS/ });
    await vi.waitFor(() => expect(mac).toHaveAttribute(
      'href',
      'https://github.com/almyty-inc/memoar/releases/download/v0.5.2/memoar-desktop-0.5.2-macos-arm64.dmg',
    ));
    expect(screen.getByRole('link', { name: /Windows/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Linux/ })).toBeInTheDocument();
  });

  it('puts the visitor\'s own platform first', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    page();
    const links = within(step(/Install memoar/)).getAllByRole('link');
    expect(links[0]).toHaveTextContent('Download for Windows');
    expect(links[0]).toHaveClass('button-primary');
  });

  it('names no endpoint for the hosted archive', () => {
    vi.spyOn(memoarApi, 'endpoint', 'get').mockReturnValue('https://api.memoar.dev/v1');
    page();
    expect(screen.getByText('npx memoar login')).toBeInTheDocument();
  });

  it('starts with nothing done and waits on the install', () => {
    page();
    expect(step(/Install memoar/)).toHaveClass('current');
    expect(step(/Approve this computer/)).not.toHaveClass('done');
    expect(step(/Sessions arrive/)).not.toHaveClass('done');
    expect(screen.getByRole('button', { name: 'Open your sessions' })).toBeDisabled();
  });

  it('waits on approval while a computer is registered but silent', () => {
    page([machine({ status: 'never_connected', sources: [] })]);
    expect(step(/Install memoar/)).toHaveClass('done');
    expect(step(/Approve this computer/)).toHaveClass('current');
  });

  it('names the computer that checked in and the agents found on it', () => {
    page([machine({ sources: machine().sources.map((source) => ({ ...source, sessionCount: 0 })) })]);
    expect(step(/Approve this computer/)).toHaveClass('done');
    expect(within(step(/Approve this computer/)).getByText('workstation')).toBeInTheDocument();
    expect(step(/Sessions arrive/)).toHaveClass('current');
    expect(screen.getByText('Agents found on this computer: Claude Code, Codex.')).toBeInTheDocument();
    expect(screen.getByText(/Waiting for the first session/)).toBeInTheDocument();
  });

  it('counts sessions as they land and opens them once there are some', () => {
    page([machine()], 37);
    expect(step(/Sessions arrive/)).toHaveClass('done');
    expect(screen.getByText('37 sessions so far.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open your sessions' })).toBeEnabled();
  });

  it('offers next steps', () => {
    page();
    expect(screen.getByRole('button', { name: 'Connect your agents' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Invite your team' })).toBeInTheDocument();
  });

  it('sends Connect your agents to the Connect agents page', () => {
    const onNavigate = vi.fn();
    render(<OnboardingView machines={[]} archived={0} onComplete={vi.fn()} onRefresh={() => Promise.resolve()} onNavigate={onNavigate} />);
    screen.getByRole('button', { name: 'Connect your agents' }).click();
    expect(onNavigate).toHaveBeenCalledWith('agents');
  });

  it('asks the archive again while it waits, so the reader does not have to reload', () => {
    vi.useFakeTimers();
    const refresh = vi.fn().mockResolvedValue(undefined);
    try {
      page([], 0, refresh);
      expect(refresh).not.toHaveBeenCalled();
      vi.advanceTimersByTime(11_000);
      expect(refresh).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops asking once sessions are there', () => {
    vi.useFakeTimers();
    const refresh = vi.fn().mockResolvedValue(undefined);
    try {
      page([machine()], 12, refresh);
      vi.advanceTimersByTime(30_000);
      expect(refresh).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the connector count', () => {
  it('states the number the archive reports', async () => {
    vi.spyOn(memoarApi, 'getCapabilities').mockResolvedValue({
      contractVersion: '0.3.0',
      connectors: ['claude-code', 'codex', 'cursor'],
      connectorCount: 3,
      uploadFormats: ['chatgpt-export'],
    });
    page([machine()]);
    expect(await screen.findByText(/3 agents' session stores/u)).toBeInTheDocument();
  });

  it('carries no number when the archive cannot be asked', async () => {
    vi.spyOn(memoarApi, 'getCapabilities').mockRejectedValue(new Error('offline'));
    page([machine()]);
    const explainer = await screen.findByText(/session stores/u);
    expect(explainer.textContent).not.toMatch(/\b\d+\b/u);
  });
});
