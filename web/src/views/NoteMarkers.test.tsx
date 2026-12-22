import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memoarApi } from '../lib/api';
import type { MemoryFact, SessionSummary } from '../lib/types';
import { MemoryView } from './Memory';
import { SearchResults } from './search/SearchResults';
import { SessionRow } from './timeline/SessionRow';

const session: SessionSummary = {
  id: 's-1', title: 'Pick a package manager', summary: 'Archived coding session',
  source: 'claude-code', sourceLabel: 'Claude Code', workspace: '/workspace/demo',
  createdAt: '2026-09-01T09:00:00.000Z', updatedAt: '2026-09-01T09:30:00.000Z',
  turnCount: 3, tokenCount: 40, redactionStatus: 'clear',
};

function fact(id: string, overrides: Partial<MemoryFact>): MemoryFact {
  return {
    id, sessionId: 's-1', sessionTitle: 'Pick a package manager', workspace: '/workspace/demo', topic: null, kind: 'fact',
    markdown: id, turnStart: null, turnEnd: null, origin: 'manual', noteKind: 'note', source: 'claude-code', author: null,
    createdAt: '2026-09-02T00:00:00.000Z', updatedAt: '2026-09-02T00:00:00.000Z', ...overrides,
  };
}

beforeEach(() => { vi.restoreAllMocks(); });

describe('note markers on lists', () => {
  it('counts the notes on a session row, and shows nothing without them', () => {
    const { rerender } = render(<SessionRow session={{ ...session, noteCount: 2 }} selected={false} onOpen={vi.fn()} />);
    expect(screen.getByText('2 notes')).toBeInTheDocument();
    rerender(<SessionRow session={session} selected={false} onOpen={vi.fn()} />);
    expect(screen.queryByText(/notes?$/u)).toBeNull();
  });

  it('says a search hit came from a note, with the passage that matched', () => {
    render(<SearchResults query="quokka" onOpen={vi.fn()} items={[{
      ...session, noteCount: 1, highlight: 'remember the quokka rollout',
      noteHit: { annotationId: 'n-1', kind: 'note', excerpt: 'remember the quokka rollout' },
    }]} />);
    expect(screen.getByText('Matched in a note')).toBeInTheDocument();
    expect(screen.getByText('1 note')).toBeInTheDocument();
    expect(screen.getByText('quokka')).toBeInTheDocument();
  });
});

describe('the all-notes view', () => {
  it('distinguishes unavailable notes from an empty archive and retries', async () => {
    const user = userEvent.setup();
    vi.spyOn(memoarApi, 'listMemory').mockResolvedValue({ items: [] });
    vi.spyOn(memoarApi, 'sessionFacets').mockResolvedValue({ sources: [], workspaces: [] });
    vi.spyOn(memoarApi, 'listMemoryFacts')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ items: [fact('A recovered note', {})] });
    render(<MemoryView />);

    const warning = await screen.findByRole('alert');
    expect(warning).toHaveTextContent('Notes and facts could not be loaded');
    expect(screen.queryByText('Nothing in memory yet')).toBeNull();
    expect(screen.queryByText(/0 facts/u)).toBeNull();
    await user.click(within(warning).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('A recovered note')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('lists every note kind with its author, and filters by author', async () => {
    const user = userEvent.setup();
    vi.spyOn(memoarApi, 'listMemory').mockResolvedValue({ items: [] });
    vi.spyOn(memoarApi, 'sessionFacets').mockResolvedValue({ sources: [], workspaces: [] });
    vi.spyOn(memoarApi, 'listMemoryFacts').mockResolvedValue({ items: [
      fact('A person wrote this', { author: { kind: 'user', id: 'u-1', name: 'Ada' } }),
      fact('An agent summarised this', { noteKind: 'summary', origin: 'agent', author: { kind: 'agent', id: 'g-1', name: 'Claude' } }),
      fact('Nobody recorded who wrote this', {}),
    ] });
    render(<MemoryView />);

    const list = await screen.findByRole('region', { name: 'Memory list' });
    expect(within(list).getByText('A person wrote this')).toBeInTheDocument();
    expect(within(list).getByText('An agent summarised this')).toBeInTheDocument();
    expect(within(list).getByText('Nobody recorded who wrote this')).toBeInTheDocument();
    expect(within(list).getByText('Claude (agent)')).toBeInTheDocument();
    expect(within(list).getByText('Unknown author')).toBeInTheDocument();
    expect(within(list).getByText('Summary')).toBeInTheDocument();

    await user.selectOptions(screen.getByRole('combobox', { name: 'Filter by author' }), 'agent:g-1');
    expect(within(list).getByText('An agent summarised this')).toBeInTheDocument();
    expect(within(list).queryByText('A person wrote this')).toBeNull();
  });
});
