import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { notesOf, type SessionNote } from '../lib/notes';
import { pathForRoute, routeForPath } from '../lib/routes';
import type { MemoryFact, SessionDetailData, SessionTurn } from '../lib/types';
import { FactPane } from './memory/FactPane';
import { NotesPanel } from './session-detail/NotesPanel';
import { SessionDetails } from './session-detail/SessionDetails';
import { Transcript } from './session-detail/Transcript';

/*
  One click from a learning to the turns it came from. The live stack version
  of this is e2e/learning-drilldown.spec.ts. Synthetic data only.
*/

const at = '2026-09-01T09:00:00.000Z';

function turn(ordinal: number): SessionTurn {
  return {
    id: `t${ordinal}`, ordinal, parentId: null, role: ordinal % 2 ? 'assistant' : 'user', createdAt: at,
    blocks: [{ id: `b${ordinal}`, kind: 'text', text: `Words of turn ${ordinal}.` }],
  };
}

function detail(count: number, total: number): SessionDetailData {
  return {
    session: {
      id: 's-1', title: 'Queue choice', summary: '', source: 'claude-code', sourceLabel: 'Claude Code', workspace: '/w',
      createdAt: at, updatedAt: at, turnCount: total, tokenCount: 0, redactionStatus: 'clear',
    },
    turns: Array.from({ length: count }, (_, index) => turn(index)),
    provenance: [],
    tokenTotals: { input: 0, output: 0, cacheRead: 0 },
    nextCursor: count < total ? 'next' : null,
  };
}

const FACT: MemoryFact = {
  id: 'f-1', sessionId: 's-1', sessionTitle: 'Queue choice', workspace: '/w', topic: 'Retries', kind: 'decision',
  markdown: 'Retry three times.', turnStart: 2, turnEnd: 3, origin: 'manual', createdAt: at, updatedAt: at,
};

describe('learning drill-down', () => {
  it('puts the cited turns in the session address and reads them back', () => {
    const path = pathForRoute({ view: 'session', sessionId: 's-1', turns: { start: 2, end: 3 } });
    expect(path).toBe('/sessions/s-1?turns=2-3');
    expect(routeForPath('/sessions/s-1', '?turns=2-3')).toEqual({ view: 'session', sessionId: 's-1', turns: { start: 2, end: 3 } });
    expect(routeForPath('/sessions/s-1', '?turns=5-2')).toEqual({ view: 'session', sessionId: 's-1' });
    expect(routeForPath('/sessions/s-1', '?turns=7')).toEqual({ view: 'session', sessionId: 's-1', turns: { start: 7, end: 7 } });
  });

  it('opens a fact at its source turns in one click', () => {
    const onOpenSession = vi.fn();
    render(<FactPane fact={FACT} project={{ key: 'w', name: 'w', path: '/w' }} onOpenSession={onOpenSession} onChanged={vi.fn()} onDeleted={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show source turns' }));
    expect(onOpenSession).toHaveBeenCalledWith('s-1', { start: 2, end: 3 });
    expect(screen.getByText(/turns 2 to 3/u)).toBeInTheDocument();
  });

  it('loads the page holding the cited turns, highlights them and moves focus to the first', () => {
    const onLoadMore = vi.fn(() => Promise.resolve());
    const props = { showThinking: false, setShowThinking: vi.fn(), focus: { start: 2, end: 3 }, onLoadMore };
    const { rerender } = render(<Transcript {...props} detail={detail(2, 4)} />);
    expect(onLoadMore).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll('.turn-cited')).toHaveLength(0);

    rerender(<Transcript {...props} detail={detail(4, 4)} />);
    const cited = [...document.querySelectorAll<HTMLElement>('.turn-cited')].map((element) => element.dataset.ordinal);
    expect(cited).toEqual(['2', '3']);
    expect(document.activeElement).toBe(document.getElementById('turn-t2'));
  });

  it('offers the span a note cites, from the span the server stamped', () => {
    const [note] = notesOf([{
      id: 'n-1', sessionId: 's-1', kind: 'summary', createdAt: at, updatedAt: at,
      value: { summary: 'Postgres queue.', span: { sessionId: 's-1', turnStart: 0, turnEnd: 3 } },
    }]);
    expect(note!.span).toEqual({ start: 0, end: 3 });
    const onShowTurns = vi.fn();
    render(<NotesPanel notes={[note as SessionNote]} onShowTurns={onShowTurns} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show turns 0 to 3' }));
    expect(onShowTurns).toHaveBeenCalledWith({ start: 0, end: 3 });
  });

  it('names where a copied session came from, and what was derived from it', () => {
    const copied = { ...detail(2, 2), provenance: [
      { kind: 'native' as const, sourceId: 'abc123', capturedAt: at, parserVersion: 'claude-code:0.7.0' },
      { kind: 'import' as const, sourceId: 'transfer:tr-1:s-0', capturedAt: at },
    ] };
    const notes = notesOf([{ id: 'n-1', sessionId: 's-1', kind: 'note', createdAt: at, updatedAt: at, value: { text: 'A note.', span: { turnStart: 1, turnEnd: 1 } } }]);
    render(<SessionDetails detail={copied} tags={[]} machineName={null} models={[]} notes={notes} />);
    expect(screen.getByText('original file abc123')).toBeInTheDocument();
    expect(screen.getByText('transfer tr-1, copied from session s-0')).toBeInTheDocument();
    expect(screen.getByText(/1 on top of this transcript, 1 citing the turns they came from/u)).toBeInTheDocument();
  });
});