import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memoarApi } from '../lib/api';
import type { PublicShare } from '../lib/public-share';
import type { Transfer } from '../lib/types';
import { SharingView } from './Sharing';

function transfer(id: string, status: Transfer['status']): Transfer {
  return {
    id,
    sessionId: 's-1',
    sessionTitle: 'Fix the ingest pipeline',
    senderEmail: 'bob@example.test',
    recipientEmail: 'ada@example.test',
    status,
    direction: 'incoming',
    createdAt: '2026-09-01T00:00:00.000Z',
  };
}

const PAGE: PublicShare = {
  id: 'p-1', sessionId: 's-1', slug: 'abc', status: 'active',
  options: { hideThinking: true, hideToolOutputs: false, hiddenTurnIds: [], hiddenBlockIds: [], allowIndexing: false },
  title: 'Fix the ingest pipeline', createdAt: '2026-09-01T00:00:00.000Z', publishedAt: '2026-09-01T00:00:00.000Z',
  expiresAt: null, viewCount: 12,
};

function view(transfers: Transfer[]) {
  return (
    <SharingView
      grants={[]}
      transfers={transfers}
      sessions={[]}
      asOf={Date.parse('2026-09-02T00:00:00.000Z')}
      onAcceptTransfer={vi.fn()}
      onDeclineTransfer={vi.fn()}
      onRevokeGrant={vi.fn()}
      onRequestTransfer={vi.fn()}
    />
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(memoarApi, 'listPublicShares').mockResolvedValue([PAGE]);
});

describe('the sharing tabs', () => {
  it('count what their panel holds, the same way as each other', () => {
    /*
      The links tab counted every grant and the transfers tab counted only the
      pending ones, so a reader with three settled transfers and none pending
      saw "Transfers 0" over a panel listing all three. How many wait for the
      reader is said once, below, where it is labelled.
    */
    render(view([transfer('t-1', 'accepted'), transfer('t-2', 'declined'), transfer('t-3', 'pending')]));

    const copiesTab = screen.getByRole('tab', { name: /Copies/u });
    expect(within(copiesTab).getByText('3')).toBeInTheDocument();
    expect(screen.getByText(/waiting for you/u)).toHaveTextContent('1 copy waiting for you');
  });

  it('offers an incoming copy with what can be done with it', async () => {
    const user = userEvent.setup();
    render(view([transfer('t-1', 'pending')]));
    await user.click(screen.getByRole('tab', { name: /Copies/u }));

    expect(screen.getByText(/masked session sent to another memoar account/u)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add to my archive' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Decline' })).toBeInTheDocument();
  });

  it('says what a settled copy means from the reader side', async () => {
    const user = userEvent.setup();
    render(view([{ ...transfer('t-1', 'accepted'), direction: 'outgoing' }]));
    await user.click(screen.getByRole('tab', { name: /Copies/u }));
    expect(screen.getByText('In their archive')).toBeInTheDocument();
  });

  it('names sending a copy for what it does', () => {
    render(view([]));
    expect(screen.queryByText(/Request transfer/u)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send a copy' })).toBeInTheDocument();
  });

  it('lists public pages with their views and the controls to manage them', async () => {
    render(view([]));
    expect(await screen.findByText('12 views')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Update public copy' })).toBeInTheDocument();

    const unpublish = vi.spyOn(memoarApi, 'unpublishPublicShare').mockResolvedValue();
    await userEvent.click(screen.getByRole('button', { name: 'Unpublish' }));
    expect(unpublish).toHaveBeenCalledWith('p-1');
  });
});
