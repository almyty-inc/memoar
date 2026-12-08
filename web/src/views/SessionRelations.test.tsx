import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { activeMinutes, mapSession } from '../lib/api/mappers';
import type { WireSessionSummary } from '../lib/api/wire';
import type { RelatedSessions, SessionSummary, SessionTurn } from '../lib/types';
import { statsFromTurns } from '../lib/session-stats';
import { SessionRelations } from './session-detail/SessionRelations';
import { SessionStatsStrip } from './session-detail/SessionStatsStrip';
import { SessionRow } from './timeline/SessionRow';

/*
  A conversation whose context ran out is listed once, as its latest part, and
  the sessions a session ran sit under it. The row says so, and the detail
  steps to the other parts and opens the subagents.
*/

const WIRE: WireSessionSummary = {
  id: 's-2', title: 'Write the rollback script', source: 'claude-code', sourceLabel: 'Claude Code', workspace: '/work/app',
  createdAt: '2026-07-14T10:00:00.000Z', updatedAt: '2026-07-14T10:10:00.000Z', turnCount: 3, tokenCount: 0, redactionStatus: 'clear',
  continuesSessionId: 's-1', subagentCount: 2, compactionCount: 3,
};

function part(id: string, title: string, extra: Partial<WireSessionSummary> = {}): SessionSummary {
  return mapSession({ ...WIRE, id, title, continuesSessionId: undefined, subagentCount: undefined, compactionCount: undefined, ...extra } as WireSessionSummary);
}

describe('a continued conversation with subagents', () => {
  it('keeps when it started and what it links to', () => {
    const session = mapSession(WIRE);
    expect(session.createdAt).toBe('2026-07-14T10:00:00.000Z');
    expect(session).toMatchObject({ continuesSessionId: 's-1', subagentCount: 2, compactionCount: 3 });
  });

  it('says on its row how often it was compacted and how many subagents it ran', () => {
    render(<SessionRow session={mapSession(WIRE)} selected={false} onOpen={() => undefined} />);
    expect(screen.getByText('compacted 3 times')).toBeInTheDocument();
    expect(screen.getByText('2 subagents')).toBeInTheDocument();
  });

  it('steps to the earlier part and opens a subagent', async () => {
    const related: RelatedSessions = {
      chain: [part('s-1', 'Plan the migration'), mapSession(WIRE)],
      subagents: [part('c-1', 'Search the schema'), part('c-2', 'Check the indexes')],
    };
    const load = vi.fn(() => Promise.resolve(related));
    const onOpen = vi.fn();
    render(<SessionRelations session={mapSession(WIRE)} load={load} onOpen={onOpen} />);

    expect(await screen.findByText('Part 2 of 2')).toBeInTheDocument();
    // The stats strip carries the compactions. The relations do not repeat them.
    expect(screen.queryByText('compacted 3 times')).not.toBeInTheDocument();
    expect(screen.queryByText('Later part')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('link', { name: 'Earlier part' }));
    expect(onOpen).toHaveBeenCalledWith('s-1');

    await userEvent.click(screen.getByText('2 subagents'));
    await userEvent.click(screen.getByRole('link', { name: 'Check the indexes' }));
    expect(onOpen).toHaveBeenLastCalledWith('c-2');
    expect(load).toHaveBeenCalledWith('s-2');
  });

  it('fetches nothing for a session that stands alone', () => {
    const load = vi.fn(() => Promise.resolve({ chain: [], subagents: [] }));
    const { container } = render(<SessionRelations session={part('alone', 'Alone')} load={load} onOpen={() => undefined} />);
    expect(load).not.toHaveBeenCalled();
    expect(container).toBeEmptyDOMElement();
  });

  it('says a compaction once, as the stat, when nothing else is linked', () => {
    const compacted = part('solo', 'Solo', { compactionCount: 1 });
    const load = vi.fn(() => Promise.resolve({ chain: [], subagents: [] }));
    const { container } = render(<SessionRelations session={compacted} load={load} onOpen={() => undefined} />);
    expect(container).toBeEmptyDOMElement();
    render(<SessionStatsStrip stats={statsFromTurns([], true)} session={compacted} loadedTurns={0} />);
    expect(screen.getByText('Compactions')).toBeInTheDocument();
    expect(screen.queryByText('compacted once')).not.toBeInTheDocument();
  });
});

describe('time spent in a session', () => {
  it('adds up the pauses of half an hour or less, not the span from first to last', () => {
    const at = (minute: number) => ({ createdAt: new Date(Date.UTC(2026, 6, 14, 9, minute)).toISOString() }) as SessionTurn;
    // 0, 5, 20 then a pause of three hours: 20 minutes.
    expect(activeMinutes([at(0), at(5), at(20), at(200)])).toBe(20);
    expect(activeMinutes([at(0)])).toBe(0);
  });
});
