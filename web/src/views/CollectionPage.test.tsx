import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoarApi } from '../lib/api';
import type { Collection, SessionSummary } from '../lib/types';
import { CollectionPage } from './collections/CollectionPage';

function session(id: string, title: string): SessionSummary {
  return {
    id, title, summary: '', source: 'codex', sourceLabel: 'Codex',
    workspace: '/work/memoar', createdAt: '2026-11-30T09:00:00Z', updatedAt: '2026-11-30T09:00:00Z',
    turnCount: 4, tokenCount: 10, redactionStatus: 'clear',
  };
}

const COLLECTION: Collection = { id: 'c-1', name: 'Ranking', description: 'Search quality work', sessionCount: 1, updatedAt: '2026-12-01T10:00:00Z', color: '#000' };
const MEMBER = session('s-1', 'Tune the ranker');

function page(overrides: Partial<Parameters<typeof CollectionPage>[0]> = {}) {
  const props = {
    collectionId: 'c-1', collection: COLLECTION, machines: [],
    onOpenSession: vi.fn(), onBack: vi.fn(), onChanged: vi.fn(), onDeleted: vi.fn(),
    ...overrides,
  };
  render(<CollectionPage {...props} />);
  return props;
}

function listPage(sessions: SessionSummary[]) {
  return { groups: [{ date: '2026-11-30', sessions }], total: sessions.length, nextCursor: null };
}

afterEach(() => { vi.restoreAllMocks(); });

describe('a collection page', () => {
  it('lists its sessions as rows that open the session', async () => {
    vi.spyOn(memoarApi, 'listCollectionSessions').mockResolvedValue([MEMBER]);
    const props = page();
    const row = await screen.findByRole('link', { name: /Tune the ranker/u });
    expect(row).toHaveAttribute('href', '/sessions/s-1');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Ranking');
    expect(screen.getByText('Search quality work')).toBeInTheDocument();
    await userEvent.click(row);
    expect(props.onOpenSession).toHaveBeenCalledWith(MEMBER);
  });

  it('removes a session without asking first', async () => {
    vi.spyOn(memoarApi, 'listCollectionSessions').mockResolvedValue([MEMBER]);
    const remove = vi.spyOn(memoarApi, 'removeSessionFromCollection').mockResolvedValue();
    const props = page();
    await userEvent.click(await screen.findByRole('button', { name: 'Remove Tune the ranker from this collection' }));
    expect(remove).toHaveBeenCalledWith('c-1', 's-1');
    await waitFor(() => expect(screen.queryByRole('link', { name: /Tune the ranker/u })).not.toBeInTheDocument());
    expect(props.onChanged).toHaveBeenCalledWith(expect.objectContaining({ id: 'c-1', sessionCount: 0 }));
  });

  it('says what to do when empty and adds the sessions picked from the archive', async () => {
    const user = userEvent.setup();
    const members = vi.spyOn(memoarApi, 'listCollectionSessions').mockResolvedValue([]);
    vi.spyOn(memoarApi, 'sessionFacets').mockResolvedValue({ sources: [], workspaces: [] });
    vi.spyOn(memoarApi, 'listSessions').mockResolvedValue(listPage([session('a', 'First'), session('b', 'Second'), session('c', 'Third')]));
    const add = vi.spyOn(memoarApi, 'addSessionsToCollection').mockResolvedValue({ ...COLLECTION, sessionCount: 2 });
    const props = page({ collection: { ...COLLECTION, sessionCount: 0 } });

    expect(await screen.findByText('No sessions in this collection yet.')).toBeInTheDocument();
    const [primary] = screen.getAllByRole('button', { name: 'Add sessions' });
    await user.click(primary!);

    const picker = await screen.findByRole('region', { name: 'Add sessions' });
    await user.click(await within(picker).findByRole('checkbox', { name: /First/u }));
    await user.click(within(picker).getByRole('checkbox', { name: /Third/u }));
    members.mockResolvedValue([session('a', 'First'), session('c', 'Third')]);
    await user.click(within(picker).getByRole('button', { name: 'Add 2 sessions' }));

    expect(add).toHaveBeenCalledWith('c-1', ['a', 'c']);
    expect(await screen.findByRole('link', { name: /Third/u })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Add sessions' })).not.toBeInTheDocument();
    expect(props.onChanged).toHaveBeenCalledWith(expect.objectContaining({ sessionCount: 2 }));
  });

  it('searches transcripts with the text typed into the picker', async () => {
    const user = userEvent.setup();
    vi.spyOn(memoarApi, 'listCollectionSessions').mockResolvedValue([MEMBER]);
    vi.spyOn(memoarApi, 'sessionFacets').mockResolvedValue({ sources: [], workspaces: [] });
    vi.spyOn(memoarApi, 'listSessions').mockResolvedValue(listPage([MEMBER]));
    const search = vi.spyOn(memoarApi, 'search').mockResolvedValue({
      items: [session('z', 'Zeta bug')], nextCursor: null,
      aggregations: { agents: [], workspaces: [] },
      meta: { requestedMode: 'hybrid', realizedMode: 'hybrid', tookMs: 1, semanticFailure: null },
    });
    page();
    await user.click(await screen.findByRole('button', { name: 'Add sessions' }));
    // A member shows ticked and cannot be added twice.
    expect(await screen.findByRole('checkbox', { name: /Tune the ranker/u })).toBeDisabled();
    await user.type(screen.getByLabelText('Search sessions to add'), 'zeta');
    expect(await screen.findByRole('checkbox', { name: /Zeta bug/u })).toBeInTheDocument();
    expect(search).toHaveBeenLastCalledWith('zeta', {});
  });

  it('names its heading after the collection, not after the edit control inside it', async () => {
    vi.spyOn(memoarApi, 'listCollectionSessions').mockResolvedValue([]);
    page();
    expect(await screen.findByRole('heading', { level: 1, name: 'Ranking' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Edit name' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit name' })).toHaveTextContent('Ranking');
  });

  it('renames in place', async () => {
    const user = userEvent.setup();
    vi.spyOn(memoarApi, 'listCollectionSessions').mockResolvedValue([]);
    const update = vi.spyOn(memoarApi, 'updateCollection').mockResolvedValue({ ...COLLECTION, name: 'Ranking v2' });
    const props = page();
    await user.click(screen.getByRole('button', { name: 'Edit name' }));
    const field = screen.getByLabelText('Name');
    await user.clear(field);
    await user.type(field, 'Ranking v2{Enter}');
    expect(update).toHaveBeenCalledWith('c-1', { name: 'Ranking v2' });
    expect(props.onChanged).toHaveBeenCalledWith(expect.objectContaining({ name: 'Ranking v2' }));
  });

  it('deletes only after confirming', async () => {
    const user = userEvent.setup();
    vi.spyOn(memoarApi, 'listCollectionSessions').mockResolvedValue([MEMBER]);
    const remove = vi.spyOn(memoarApi, 'deleteCollection').mockResolvedValue();
    const props = page();
    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete collection' }));
    expect(remove).not.toHaveBeenCalled();
    expect(screen.getByText(/stay in the archive/u)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete collection' }));
    expect(remove).toHaveBeenCalledWith('c-1');
    expect(props.onDeleted).toHaveBeenCalledWith('c-1');
  });
});
