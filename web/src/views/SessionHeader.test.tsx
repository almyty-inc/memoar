import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { statsFromTurns } from '../lib/session-stats';
import type { SessionSummary } from '../lib/types';
import { SessionHeader, visibleActions } from './session-detail/SessionHeader';

/*
  The header's top row holds the chips, wrapping across the width, and the
  actions on the right. The title has the whole width below, and the date
  range sits under it. In a narrow pane the secondary actions move into More
  and Continue in… stays the primary button.
*/

const SESSION: SessionSummary = {
  id: 's-1', title: 'Fix the login redirect after the session expires on a shared device', summary: '',
  source: 'claude-code', sourceLabel: 'Claude Code', workspace: '/work/memoar', branch: 'main', model: 'claude-opus',
  createdAt: '2026-09-01T09:00:00Z', updatedAt: '2026-09-01T09:30:00Z', turnCount: 2, tokenCount: 4, redactionStatus: 'clear',
};

const noop = () => undefined;

function header(width: number) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width, height: 120, x: 0, y: 0, top: 0, left: 0, right: width, bottom: 120, toJSON: noop });
  const handlers = { onShare: vi.fn(), onExport: vi.fn(), onSaveToMemory: vi.fn(), onConvert: vi.fn() };
  const { container } = render(
    <SessionHeader session={SESSION} stats={statsFromTurns([], true)} machineName="studio" busyAction={null} pinned={false}
      collectionsAvailable showThinking={false} onShowThinking={noop} onBack={noop} onPack={noop} onCollection={noop}
      onPin={noop} onCopyId={noop} onDelete={noop} {...handlers} />,
  );
  return { container, handlers };
}

afterEach(() => { vi.restoreAllMocks(); });

describe('the session header', () => {
  it('puts the chips and actions on one row, the title under them and the dates under the title', () => {
    const { container } = header(1200);
    const root = container.querySelector('header.session-header')!;
    const children = [...root.children].map((child) => child.className);
    expect(children).toEqual(['session-header-top', 'session-title', 'session-header-foot']);
    const top = root.querySelector('.session-header-top')!;
    expect(top.querySelector('.session-tags')).not.toBeNull();
    expect(top.querySelector('.session-actions')).not.toBeNull();
    expect(within(top as HTMLElement).queryByRole('heading')).toBeNull();
    expect(root.querySelector('.session-header-foot .session-meta')).toHaveTextContent('Sep');
  });

  it('shows every action as a button when the header is wide', () => {
    header(1200);
    const actions = screen.getByRole('group', { name: 'Session actions' });
    for (const name of ['Save to memory', 'Share', 'Export', 'Continue in…']) expect(within(actions).getByRole('button', { name })).toBeInTheDocument();
  });

  it('moves Save to memory and Export into More in the split pane at 1440 wide', async () => {
    const user = userEvent.setup();
    const { container, handlers } = header(700);
    const actions = screen.getByRole('group', { name: 'Session actions' });
    expect(container.querySelector('.session-header')).toHaveClass('session-header-compact');
    expect(within(actions).queryByRole('button', { name: 'Export' })).toBeNull();
    expect(within(actions).getByRole('button', { name: 'Share' })).toBeInTheDocument();
    expect(within(actions).getByRole('button', { name: 'Continue in…' })).toHaveClass('button-primary');
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Export' }));
    expect(handlers.onExport).toHaveBeenCalled();
  });

  it('keeps only Continue in… and More beside the chips when very narrow', async () => {
    const user = userEvent.setup();
    const { handlers } = header(520);
    const actions = screen.getByRole('group', { name: 'Session actions' });
    expect(within(actions).getAllByRole('button').map((button) => button.textContent || button.getAttribute('aria-label'))).toEqual(['Continue in…', 'More actions']);
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Share' }));
    expect(handlers.onShare).toHaveBeenCalled();
  });

  it('picks the buttons by width, and counts an unmeasured header as wide', () => {
    expect(visibleActions(null)).toBe('all');
    expect(visibleActions(1920)).toBe('all');
    expect(visibleActions(899)).toBe('share');
    expect(visibleActions(639)).toBe('none');
  });

  it('wraps the chips across the row and gives the title the full width', () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../styles/session.css'), 'utf8');
    const rule = (selector: string) => css.match(new RegExp(`^${selector.replaceAll('.', '\\.')} \\{([^}]*)\\}`, 'mu'))?.[1] ?? '';
    expect(rule('.session-header-top')).toMatch(/flex-wrap: wrap/u);
    expect(rule('.session-tags')).toMatch(/flex-wrap: wrap/u);
    expect(rule('.session-tags')).toMatch(/flex: 1 1/u);
    expect(rule('.session-actions')).toMatch(/margin-left: auto/u);
    expect(css).toMatch(/\.session-header \{[^}]*flex-direction: column/u);
  });
});
