import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { buildCommands } from '../app/commands';
import { memoryCommands } from '../app/search-sources';
import type { ProjectSummary } from '../lib/project-index';
import type { SessionSummary } from '../lib/types';
import { CommandPalette } from './CommandPalette';
import { arrange, fuzzyScore, rank, type Command } from './command-search';

function command(id: string, label: string, extra: Partial<Command> = {}): Command {
  return { id, group: 'Go to', label: () => label, run: vi.fn(), ...extra };
}

function session(id: string, title: string): SessionSummary {
  return {
    id, title, summary: '', source: 'codex', sourceLabel: 'Codex', workspace: '/work/memoar',
    createdAt: '2026-09-01T09:00:00Z', updatedAt: '2026-09-01T09:00:00Z', turnCount: 2, tokenCount: 4, redactionStatus: 'clear',
  };
}

const PROJECT: ProjectSummary = {
  key: '/work/finokay', name: 'finokay', detectedName: 'finokay', paths: ['/work/finokay'], sessions: 4,
  lastActivityAt: '2026-09-01', agents: [], tokenCount: 0, branches: [], hidden: false,
};

describe('fuzzy matching', () => {
  it('finds letters at word starts', () => {
    expect(fuzzyScore('ftc', 'Fix timeline cursor')).not.toBeNull();
  });

  it('rejects letters scattered across unrelated words', () => {
    // "dark" used to find "Debug websocket reconnect loop".
    expect(fuzzyScore('dark', 'Debug websocket reconnect loop')).toBeNull();
  });

  it('ranks a whole-word match above a scattered one', () => {
    const ranked = rank([command('a', 'Debug cache'), command('b', 'Cursor fix')], 'cursor');
    expect(ranked.map((entry) => entry.id)).toEqual(['b']);
  });

  it('keeps commands that need a query out of the empty list', () => {
    const ranked = rank([command('a', 'Sessions'), command('b', 'Use the dark theme', { needsQuery: true })], '');
    expect(ranked.map((entry) => entry.id)).toEqual(['a']);
  });
});

describe('arranging results', () => {
  it('lists the Search page first, then sessions, projects, memory and places, each found once', () => {
    const arranged = arrange(
      [command('go', 'Settings'), command('p', 'finokay', { group: 'Projects' }), command('session-1', 'One', { group: 'Sessions' }), command('s', 'Search', { group: 'Search' })],
      [command('m', 'CLAUDE.md', { group: 'Memory' }), command('session-1', 'One', { group: 'Sessions' }), command('session-2', 'Two', { group: 'Sessions' })],
    );
    expect(arranged.map((entry) => entry.id)).toEqual(['s', 'session-1', 'session-2', 'p', 'm', 'go']);
  });
});

describe('the search box', () => {
  function box(commands: Command[], sources = [] as Parameters<typeof CommandPalette>[0]['sources']) {
    render(<CommandPalette commands={commands} {...(sources ? { sources } : {})} />);
    return screen.getByRole('combobox', { name: 'Search or jump to' });
  }

  it('opens the Search page for the query on Enter', async () => {
    const searchFor = vi.fn();
    const commands = buildCommands({ sessions: [], openSessionId: undefined, navigate: vi.fn(), openSession: vi.fn(), searchFor });
    const input = box(commands);
    await userEvent.type(input, 'rollback{Enter}');
    expect(searchFor).toHaveBeenCalledWith('rollback');
    expect(input).toHaveValue('');
    expect(input).toHaveAttribute('aria-expanded', 'false');
  });

  it('reaches a place with the arrow keys and runs it on Enter', async () => {
    const navigate = vi.fn();
    const commands = buildCommands({ sessions: [], openSessionId: undefined, navigate, openSession: vi.fn(), searchFor: vi.fn() });
    const input = box(commands);
    await userEvent.type(input, 'sett');
    expect(screen.getAllByRole('option')[0]).toHaveTextContent('Search all sessions for “sett”');
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('option', { name: /Settings/u })).toHaveAttribute('aria-selected', 'true');
    await userEvent.keyboard('{Enter}');
    expect(navigate).toHaveBeenCalledWith('settings');
  });

  it('groups live sessions, projects, memory and places as the reader types', async () => {
    const openSession = vi.fn();
    const commands = buildCommands({
      sessions: [session('a', 'Fix the finance export')], openSessionId: undefined, navigate: vi.fn(), openSession, searchFor: vi.fn(),
      projects: [PROJECT], openProject: vi.fn(),
    });
    const found = vi.fn(() => Promise.resolve([command('session-b', 'Reconcile finance ledgers', { group: 'Sessions', run: openSession })]));
    const memory = () => Promise.resolve(memoryCommands({
      documents: [{ id: 'd-1', title: 'Finance rules', path: '/work/finokay/CLAUDE.md' } as never],
      facts: [],
    }, 'fin', vi.fn()));
    const input = box(commands, [found, memory]);
    await userEvent.type(input, 'fin');

    expect(await screen.findByRole('option', { name: /Reconcile finance ledgers/u })).toBeInTheDocument();
    expect(await screen.findByRole('option', { name: /Finance rules/u })).toBeInTheDocument();
    const list = screen.getByRole('listbox', { name: 'Results' });
    const headings = [...list.querySelectorAll('.palette-group')].map((heading) => heading.textContent);
    expect(headings).toEqual(['Search', 'Sessions', 'Projects', 'Memory']);
    expect(within(list).getAllByRole('option').map((option) => option.textContent)).toContain('finokay4 sessions');
    expect(found).toHaveBeenCalledWith('fin', expect.anything());
  });

  it('closes the list on Escape and asks nothing for an empty query', async () => {
    const source = vi.fn(() => Promise.resolve([]));
    const input = box([command('a', 'Sessions')], [source]);
    await userEvent.click(input);
    expect(input).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('option', { name: 'Sessions' })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(input).toHaveAttribute('aria-expanded', 'false');
    expect(source).not.toHaveBeenCalled();
  });

  it('offers no separate Search place, since the box is the way in', () => {
    const commands = buildCommands({ sessions: [], openSessionId: undefined, navigate: vi.fn(), openSession: vi.fn(), searchFor: vi.fn() });
    expect(commands.find((entry) => entry.id === 'go-search')).toBeUndefined();
  });
});
