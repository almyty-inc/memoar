import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoarApi } from '../lib/api';
import type { SessionDetailData } from '../lib/types';
import { SessionDetailView } from './SessionDetail';

function detail(): SessionDetailData {
  return {
    session: {
      id: 's-1', title: 'Pick a package manager', summary: 'Archived coding session',
      source: 'claude-code', sourceLabel: 'Claude Code', workspace: '/workspace/demo',
      createdAt: '2026-09-01T09:00:00.000Z', updatedAt: '2026-09-01T09:30:00.000Z',
      turnCount: 1, tokenCount: 40, durationMinutes: 30, redactionStatus: 'clear',
    },
    turns: [{
      id: 't-1', ordinal: 0, parentId: null, role: 'assistant', createdAt: '2026-09-01T09:00:00.000Z',
      blocks: [{ id: 'b-1', kind: 'text', text: 'We use pnpm in this repository.' }],
    }],
    provenance: [],
    tokenTotals: { input: 20, output: 20, cacheRead: 0 },
    nextCursor: null,
  };
}

function view() {
  return (
    <SessionDetailView detail={detail()} collections={[]} machines={[]} onBack={vi.fn()} onBuildPack={vi.fn()} onConvert={vi.fn()}
      onConversionStatus={vi.fn()} onDeleted={vi.fn()} onArchiveChanged={vi.fn()} />
  );
}

beforeEach(() => {
  vi.spyOn(memoarApi, 'listAnnotations').mockResolvedValue({ items: [] });
  vi.spyOn(memoarApi, 'getDistillationSettings').mockRejectedValue(new Error('offline'));
});
afterEach(() => { vi.restoreAllMocks(); });

describe('save to memory from a session', () => {
  it('is a visible action on the session', async () => {
    const user = userEvent.setup();
    render(view());
    await user.click(screen.getByRole('button', { name: 'Save to memory' }));
    expect(await screen.findByRole('dialog', { name: 'Save to memory' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Fact 1' })).toHaveValue('');
  });

  it('saves a passage selected in the transcript', async () => {
    const user = userEvent.setup();
    render(view());
    const passage = await screen.findByText('We use pnpm in this repository.');
    act(() => {
      const range = document.createRange();
      range.selectNodeContents(passage);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      fireEvent.mouseUp(passage);
    });

    await user.click(await screen.findByRole('button', { name: 'Save selection to memory' }));
    expect(await screen.findByRole('textbox', { name: 'Fact 1' })).toHaveValue('We use pnpm in this repository.');
  });
});
