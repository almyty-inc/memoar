import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsView } from './Settings';
import { memoarApi, type ConnectedApp } from '../lib/api';

const CLAUDE: ConnectedApp = {
  id: 'a-1', clientName: 'Claude', clientUri: 'https://claude.ai', scopes: ['mcp:use', 'archive:write'],
  connectedAt: '2026-12-01T10:00:00.000Z', lastUsedAt: '2026-12-06T10:00:00.000Z',
};
const CHATGPT: ConnectedApp = {
  id: 'a-2', clientName: 'ChatGPT', clientUri: null, scopes: ['mcp:use'], connectedAt: '2026-12-02T10:00:00.000Z', lastUsedAt: null,
};

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(memoarApi, 'getSettings').mockResolvedValue({
    redaction: { secretScan: true, pathScan: true, emailScan: false, customPatterns: [] },
    retention: { policy: 'indefinite', exemptCollected: true },
    updatedAt: null,
  });
  vi.spyOn(memoarApi, 'getDistillationSettings').mockResolvedValue({
    provider: 'none', model: null, enabled: false, keySet: false, keyHint: null,
    monthlyBudgetCents: 0, monthlySpentCents: 0, remainingCents: 0, budgetWindowStartedAt: '2026-09-01T00:00:00.000Z',
  });
  vi.spyOn(memoarApi, 'getMcpStatus').mockResolvedValue({ available: true, contractVersion: '0.5.2', tools: ['search_sessions'] });
});

async function openConnectedApps(): Promise<void> {
  render(<SettingsView apiKeys={[]} mcpEndpoint="https://api.memoar.test/mcp" user={null} onCreateKey={vi.fn()} onKeyRevoked={vi.fn()} />);
  await userEvent.click(screen.getByRole('button', { name: 'Connected apps' }));
}

/** Connected apps: MCP clients approved over OAuth, and taking that approval back. */
describe('connected apps', () => {
  it('lists each app with what it may do, when it connected and when it was last used', async () => {
    vi.spyOn(memoarApi, 'listConnectedApps').mockResolvedValue({ items: [CLAUDE, CHATGPT] });
    await openConnectedApps();

    expect(await screen.findByText('Claude')).toBeInTheDocument();
    expect(screen.getByText('Read and write')).toBeInTheDocument();
    expect(screen.getByText('Read only')).toBeInTheDocument();
    expect(screen.getByText('Never used')).toBeInTheDocument();
    expect(screen.getAllByText(/^Connected \w{3} \d/u, { selector: '.row-meta' })).toHaveLength(2);
  });

  it('revokes an app and removes it from the list', async () => {
    vi.spyOn(memoarApi, 'listConnectedApps').mockResolvedValue({ items: [CLAUDE, CHATGPT] });
    const revoke = vi.spyOn(memoarApi, 'revokeConnectedApp').mockResolvedValue(undefined);
    await openConnectedApps();

    await userEvent.click(await screen.findByLabelText('Revoke Claude'));

    expect(revoke).toHaveBeenCalledWith('a-1');
    expect(screen.queryByText('Claude')).toBeNull();
    expect(screen.getByText('ChatGPT')).toBeInTheDocument();
  });

  it('says so when revoking fails, and keeps the app listed', async () => {
    vi.spyOn(memoarApi, 'listConnectedApps').mockResolvedValue({ items: [CLAUDE] });
    vi.spyOn(memoarApi, 'revokeConnectedApp').mockRejectedValue(new Error('No connected app has this id'));
    await openConnectedApps();

    await userEvent.click(await screen.findByLabelText('Revoke Claude'));

    expect(await screen.findByRole('alert')).toHaveTextContent('No connected app has this id');
    expect(screen.getByText('Claude')).toBeInTheDocument();
  });

  it('says how to connect one when there are none', async () => {
    vi.spyOn(memoarApi, 'listConnectedApps').mockResolvedValue({ items: [] });
    await openConnectedApps();
    const section = (await screen.findByRole('heading', { name: 'Connected apps' })).closest('section')!;
    expect(await within(section).findByText(/No apps connected/u)).toBeInTheDocument();
  });
});
