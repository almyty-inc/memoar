import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoarApi } from '../lib/api';
import type { Annotation, SessionDetailData } from '../lib/types';
import { SessionDetailView } from './SessionDetail';

function detail(): SessionDetailData {
  return {
    session: {
      id: 's-1', title: 'Pick a package manager', summary: 'Archived coding session',
      source: 'claude-code', sourceLabel: 'Claude Code', workspace: '/workspace/demo',
      createdAt: '2026-09-01T09:00:00.000Z', updatedAt: '2026-09-01T09:30:00.000Z',
      turnCount: 2, tokenCount: 40, durationMinutes: 30, redactionStatus: 'clear',
    },
    turns: [
      {
        id: 't-1', ordinal: 0, parentId: null, role: 'user', createdAt: '2026-09-01T09:00:00.000Z',
        blocks: [{ id: 'b-1', kind: 'text', text: 'Which package manager?' }],
      },
      {
        id: 't-2', ordinal: 1, parentId: 't-1', role: 'assistant', createdAt: '2026-09-01T09:01:00.000Z',
        blocks: [{ id: 'b-2', kind: 'text', text: 'We use pnpm in this repository.' }, { id: 'b-3', kind: 'text', text: 'Run pnpm install.' }],
      },
    ],
    provenance: [],
    tokenTotals: { input: 20, output: 20, cacheRead: 0 },
    nextCursor: null,
  };
}

const at = '2026-09-02T10:00:00.000Z';
const annotations: Annotation[] = [
  { id: 'n-session', sessionId: 's-1', kind: 'note', value: { markdown: 'Whole session note' }, author: { kind: 'user', id: 'u-1', name: 'Ada' }, createdAt: at, updatedAt: at },
  { id: 'n-block', sessionId: 's-1', turnId: 't-2', blockId: 'b-2', kind: 'note', value: { markdown: 'pnpm was chosen for workspaces' }, author: { kind: 'agent', id: 'g-1', name: 'Claude' }, createdAt: at, updatedAt: at },
  { id: 'n-summary', sessionId: 's-1', turnId: 't-1', kind: 'summary', value: { text: 'Asked about tooling' }, createdAt: at, updatedAt: at },
  { id: 'pin', sessionId: 's-1', kind: 'pin', value: {}, createdAt: at, updatedAt: at },
];

function view() {
  return (
    <SessionDetailView detail={detail()} collections={[]} machines={[]} onBack={vi.fn()} onBuildPack={vi.fn()} onConvert={vi.fn()}
      onConversionStatus={vi.fn()} onDeleted={vi.fn()} onArchiveChanged={vi.fn()} />
  );
}

beforeEach(() => {
  vi.spyOn(memoarApi, 'listAnnotations').mockResolvedValue({ items: annotations });
  vi.spyOn(memoarApi, 'getDistillationSettings').mockRejectedValue(new Error('offline'));
});
afterEach(() => { vi.restoreAllMocks(); });

describe('notes on a session', () => {
  it('offers another attempt when annotations fail and keeps the transcript open', async () => {
    const user = userEvent.setup();
    vi.spyOn(memoarApi, 'listAnnotations').mockRejectedValueOnce(new Error('offline'));
    render(view());

    const warning = await screen.findByRole('alert');
    expect(warning).toHaveTextContent('Notes, tags and pins could not be loaded');
    expect(screen.getByText('Which package manager?')).toBeInTheDocument();
    await user.click(within(warning).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Whole session note')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('lists every note and summary in the panel with its author, and an unknown author as such', async () => {
    render(view());
    const panel = await screen.findByRole('region', { name: 'Notes' });
    expect(within(panel).getByText('Whole session note')).toBeInTheDocument();
    expect(within(panel).getByText('pnpm was chosen for workspaces')).toBeInTheDocument();
    expect(within(panel).getByText('Asked about tooling')).toBeInTheDocument();
    expect(within(panel).getByText('Ada')).toBeInTheDocument();
    expect(within(panel).getByText('Claude (agent)')).toBeInTheDocument();
    expect(within(panel).getByText('Unknown author')).toBeInTheDocument();
    expect(within(panel).getByText('Summary')).toBeInTheDocument();
    expect(within(panel).getByText('3 notes')).toBeInTheDocument();
  });

  it('draws a bound note inline at its block and turn, and links both ways', async () => {
    const user = userEvent.setup();
    const { container } = render(view());
    await screen.findByRole('region', { name: 'Notes' });

    const blockNote = container.querySelector('#inline-note-n-block')!;
    expect(blockNote, 'a note on a block is drawn in the transcript').not.toBeNull();
    // Right after the block it is about, before the next block of the same turn.
    const turn = container.querySelector('#turn-t-2')!;
    expect(turn.contains(blockNote)).toBe(true);
    expect(within(turn as HTMLElement).getByText('pnpm was chosen for workspaces')).toBeInTheDocument();
    const text = turn.textContent;
    expect(text.indexOf('We use pnpm')).toBeLessThan(text.indexOf('pnpm was chosen'));
    expect(text.indexOf('pnpm was chosen')).toBeLessThan(text.indexOf('Run pnpm install'));
    expect(container.querySelector('#turn-t-1 #inline-note-n-summary'), 'a note on a turn is drawn at the turn').not.toBeNull();
    expect(container.querySelector('#inline-note-n-session'), 'a note on the whole session stays in the panel').toBeNull();

    await user.click(within(blockNote as HTMLElement).getByRole('link', { name: 'In notes' }));
    expect(document.activeElement?.id).toBe('note-n-block');

    const panelEntry = container.querySelector('#note-n-block') as HTMLElement;
    await user.click(within(panelEntry).getByRole('button', { name: 'Show in transcript' }));
    expect(document.activeElement?.id).toBe('inline-note-n-block');
  });
});
