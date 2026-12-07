import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { memoarApi } from '../lib/api';
import type { Collection, SessionSummary, TimelineGroup } from '../lib/types';
import { TimelineView } from './Timeline';

function session(id: string): SessionSummary {
  return {
    id, title: `Session ${id}`, summary: '', source: 'codex', sourceLabel: 'Codex',
    workspace: '/work/memoar', createdAt: '2026-09-01T09:00:00Z', updatedAt: '2026-09-01T09:00:00Z',
    turnCount: 2, tokenCount: 4, redactionStatus: 'clear',
  };
}

const groups: TimelineGroup[] = [{ date: '2026-09-01', sessions: ['a', 'b', 'c', 'd'].map(session) }];
const RANKING: Collection = { id: 'c-1', name: 'Ranking', description: '', sessionCount: 3, updatedAt: '2026-12-01T10:00:00Z', color: '#000' };

function view(props: Partial<Parameters<typeof TimelineView>[0]> = {}) {
  const onOpen = vi.fn();
  render(
    <TimelineView groups={groups} machines={[]} archived={4} asOf={Date.parse('2026-09-02T00:00:00Z')} onOpen={onOpen} onConnect={vi.fn()}
      hasMore={false} loadingMore={false} onLoadMore={vi.fn()} loadFacets={() => Promise.resolve({ sources: [], workspaces: [] })} {...props} />,
  );
  return { onOpen };
}

// jsdom lays nothing out, so the virtual list would draw no rows at all.
const sizes = ['offsetHeight', 'offsetWidth'] as const;
const originals = sizes.map((size) => Object.getOwnPropertyDescriptor(HTMLElement.prototype, size));
beforeAll(() => {
  for (const size of sizes) Object.defineProperty(HTMLElement.prototype, size, { configurable: true, get: () => 800 });
});
afterAll(() => {
  sizes.forEach((size, index) => {
    const original = originals[index];
    if (original) Object.defineProperty(HTMLElement.prototype, size, original);
  });
});
afterEach(() => { vi.restoreAllMocks(); });

describe('selecting sessions in the list', () => {
  it('ticks rows, shift-click ticks the range, and a plain click still opens', async () => {
    const user = userEvent.setup();
    const { onOpen } = view();
    expect(screen.queryByRole('region', { name: 'Selected sessions' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: 'Select Session a' }));
    fireEvent.click(screen.getByRole('link', { name: /Session c/u }), { shiftKey: true });

    const bar = screen.getByRole('region', { name: 'Selected sessions' });
    expect(bar).toHaveTextContent('3 sessions selected');
    expect(screen.getByRole('checkbox', { name: 'Select Session b' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select Session d' })).not.toBeChecked();
    expect(onOpen).not.toHaveBeenCalled();

    await user.click(screen.getByRole('link', { name: /Session d/u }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'd' }));

    await user.click(within(bar).getByRole('button', { name: 'Clear selection' }));
    expect(screen.queryByRole('region', { name: 'Selected sessions' })).not.toBeInTheDocument();
  });

  it('adds the selection to an existing collection in one request', async () => {
    const user = userEvent.setup();
    vi.spyOn(memoarApi, 'listCollections').mockResolvedValue([RANKING]);
    const add = vi.spyOn(memoarApi, 'addSessionsToCollection').mockResolvedValue({ ...RANKING, sessionCount: 5 });
    const onCollectionsChanged = vi.fn();
    const onOpenCollection = vi.fn();
    view({ onCollectionsChanged, onOpenCollection });

    await user.click(screen.getByRole('checkbox', { name: 'Select Session a' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Session b' }));
    await user.click(screen.getByRole('button', { name: 'Add to collection…' }));
    await user.click(await screen.findByRole('button', { name: /Ranking/u }));

    expect(add).toHaveBeenCalledWith('c-1', ['a', 'b']);
    expect(await screen.findByText('Added 2 sessions to Ranking.')).toBeInTheDocument();
    expect(onCollectionsChanged).toHaveBeenCalled();
    expect(screen.getByRole('checkbox', { name: 'Select Session a' })).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Open collection' }));
    expect(onOpenCollection).toHaveBeenCalledWith('c-1');
  });

  it('creates a collection inline and adds the selection to it', async () => {
    const user = userEvent.setup();
    vi.spyOn(memoarApi, 'listCollections').mockResolvedValue([]);
    const create = vi.spyOn(memoarApi, 'createCollection').mockResolvedValue({ ...RANKING, id: 'c-new', name: 'Fresh', sessionCount: 0 });
    const add = vi.spyOn(memoarApi, 'addSessionsToCollection').mockResolvedValue({ ...RANKING, id: 'c-new', name: 'Fresh', sessionCount: 1 });
    view();

    await user.click(screen.getByRole('checkbox', { name: 'Select Session c' }));
    await user.click(screen.getByRole('button', { name: 'Add to collection…' }));
    await user.type(screen.getByLabelText('New collection name'), 'Fresh');
    await user.click(screen.getByRole('button', { name: 'Create and add' }));

    expect(create).toHaveBeenCalledWith('Fresh', '');
    expect(add).toHaveBeenCalledWith('c-new', ['c']);
    expect(await screen.findByText('Added 1 session to Fresh.')).toBeInTheDocument();
  });
});

describe('the checkbox over the agent mark', () => {
  const rowOf = (title: string) => screen.getByRole('checkbox', { name: `Select ${title}` }).closest('.selectable-row');

  it('leaves the open row its agent mark until something is selected', async () => {
    const user = userEvent.setup();
    view({ selectedId: 'b' });
    expect(rowOf('Session b')).toHaveClass('is-open');
    expect(rowOf('Session b')).not.toHaveClass('is-selecting');
    expect(rowOf('Session a')).not.toHaveClass('is-open');

    await user.click(screen.getByRole('checkbox', { name: 'Select Session a' }));
    for (const title of ['Session a', 'Session b', 'Session c']) expect(rowOf(title)).toHaveClass('is-selecting');
  });

  it('shows on hover or keyboard focus for other rows, and never for the open row by itself', () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../styles/collections.css'), 'utf8');
    const rules = [...css.matchAll(/([^{}]*)\{\s*opacity: 1;\s*\}/gu)].map((match) => match[1]!.replaceAll(/\/\*[\s\S]*?\*\//gu, ''));
    const selectors = (rules.find((rule) => rule.includes('.row-check')) ?? '').split(',').map((part) => part.trim());
    expect(selectors).toEqual([
      '.selectable-row:not(.is-open):hover .row-check',
      '.selectable-row:not(.is-open):has(:focus-visible) .row-check',
      '.selectable-row.is-selecting .row-check',
      '.row-check:hover',
      '.row-check:has(:focus-visible)',
    ]);
    expect(css).toMatch(/\.row-check \{[^}]*opacity: 0;/u);
  });
});
