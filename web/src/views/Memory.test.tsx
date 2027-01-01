import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AddFactsModal } from './memory/AddFactsModal';
import { MemoryView } from './Memory';
import { memoarApi } from '../lib/api';
import type { MemoryDocument, MemoryFact, MemoryRevision } from '../lib/types';

/** A global file has no workspace at all, rather than an undefined one. */
function document(overrides: Partial<MemoryDocument> = {}, workspacePath: string | null = '/workspace/memoar'): MemoryDocument {
  return {
    id: 'doc-1',
    scope: 'project',
    machineId: 'machine-1',
    ...(workspacePath === null ? {} : { workspacePath }),
    path: '/workspace/memoar/AGENTS.md',
    title: 'AGENTS.md',
    readers: ['codex', 'cursor', 'zed'],
    contentHash: 'a'.repeat(64),
    capturedAt: '2026-08-20T00:00:00.000Z',
    changedAt: '2026-08-19T00:00:00.000Z',
    redactionStatus: 'clear',
    redactionFindings: [],
    ...overrides,
  };
}

function revision(id: string, text: string, capturedAt: string, documentId = 'doc-1'): MemoryRevision {
  return { id, documentId, contentHash: id.padEnd(64, '0'), text, size: text.length, capturedAt };
}

function serve(documents: MemoryDocument[], facts: MemoryFact[] = [], workspaces: string[] = []) {
  vi.spyOn(memoarApi, 'listMemory').mockResolvedValue({ items: documents });
  vi.spyOn(memoarApi, 'listMemoryFacts').mockResolvedValue({ items: facts });
  vi.spyOn(memoarApi, 'sessionFacets').mockResolvedValue({ sources: [], workspaces: workspaces.map((path) => ({ path, sessions: 1, lastUpdatedAt: '2026-08-20T00:00:00.000Z' })) });
}

beforeEach(() => {
  vi.restoreAllMocks();
  try { window.localStorage.clear(); } catch { /* not needed when storage is unavailable */ }
});

describe('the memory page', () => {
  it('loads the first project when Add facts opens before the project list arrives', async () => {
    const list = vi.spyOn(memoarApi, 'listSessions').mockResolvedValue({ groups: [], total: 0, nextCursor: null });
    const props = { open: true, initialWorkspace: null, onClose: vi.fn(), onSaved: vi.fn() };
    const dialog = render(<AddFactsModal {...props} loading workspaces={[]} />);
    expect(screen.getByText('Loading projects')).toBeInTheDocument();
    expect(list).not.toHaveBeenCalled();
    dialog.rerender(<AddFactsModal {...props} loading={false} workspaces={['/workspace/example']} />);
    expect(await screen.findByText('No sessions in this project')).toBeInTheDocument();
    expect(list).toHaveBeenCalledWith({ workspace: '/workspace/example' }, null, 50);
  });

  it('says what it is, counts what it holds, and groups by project with Global first', async () => {
    serve([
      document(),
      document({ id: 'doc-2', scope: 'global', path: '/Users/ada/.claude/CLAUDE.md', title: 'CLAUDE.md', readers: ['claude-code'] }, null),
    ]);

    render(<MemoryView />);

    expect(await screen.findByText(/What your agents read before they start/u)).toBeInTheDocument();
    expect(screen.getByText('2 files · 0 facts · 1 project')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add facts' })).toBeInTheDocument();
    const groups = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
    expect(groups[0]).toMatch(/^Global/u);
    expect(groups[1]).toMatch(/^memoar/u);
    // Agents are named the same way as on the session list.
    expect(screen.getAllByText('Codex CLI, Cursor, Zed').length).toBeGreaterThan(0);
    // When the text changed, not when it was synced.
    expect(screen.getAllByText(/^Changed /u).length).toBeGreaterThan(0);
  });

  it('shows a file formatted, with a Raw switch and older versions', async () => {
    serve([document()]);
    vi.spyOn(memoarApi, 'getMemory').mockResolvedValue({
      document: document(),
      revisions: [
        revision('r2', '# Rules\n\n- Be terse.\n- Never guess.', '2026-08-20T00:00:00.000Z'),
        revision('r1', 'Be terse.', '2026-08-19T00:00:00.000Z'),
      ],
    });
    const user = userEvent.setup();

    render(<MemoryView />);
    await user.click(await screen.findByText('/workspace/memoar/AGENTS.md'));

    expect(await screen.findByRole('heading', { name: 'Rules' })).toBeInTheDocument();
    expect(screen.getByText('Never guess.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Raw' }));
    expect(screen.getByText(/# Rules/u)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Formatted' }));

    await user.click(screen.getByRole('button', { name: /^Changed Aug 19, 2026/u }));
    expect(await screen.findByText('Be terse.')).toBeInTheDocument();
  });

  it('reads a Claude Code memory folder as typed entries under its project, with working links', async () => {
    const base = '/home/someone/.claude/projects/-work-demo/memory';
    const index = document({ id: 'idx', scope: 'global', path: `${base}/MEMORY.md`, title: 'MEMORY.md', readers: ['claude-code'] }, null);
    const small = document({ id: 'small', scope: 'global', path: `${base}/feedback_small.md`, title: 'feedback_small.md', readers: ['claude-code'] }, null);
    const state = document({ id: 'state', scope: 'global', path: `${base}/project_state.md`, title: 'project_state.md', readers: ['claude-code'] }, null);
    serve([index, small, state], [], ['/work/demo']);
    const texts: Record<string, string> = {
      idx: '- [Small files](feedback_small.md) — keep files short\n- [Gone](missing.md) — not captured\n',
      small: '---\nname: small-files\ndescription: Keep files short\nmetadata:\n  type: feedback\n---\nSee [[project-state]] and [[nowhere]].\n',
      state: '---\nname: project-state\ntype: project\n---\nBuild state.\n',
    };
    vi.spyOn(memoarApi, 'getMemory').mockImplementation((id: string) => {
      const found = [index, small, state].find((entry) => entry.id === id)!;
      return Promise.resolve({ document: found, revisions: [{ ...revision(`${id}-r`, texts[id]!, '2026-08-20T00:00:00.000Z', id), contentHash: found.contentHash }] });
    });
    const user = userEvent.setup();

    render(<MemoryView />);
    expect(await screen.findByRole('heading', { name: /^demo/u })).toBeInTheDocument();
    await user.click(screen.getByText('Claude Code memory'));

    const feedback = await screen.findByRole('region', { name: 'Feedback' });
    expect(within(feedback).getByText('Small files')).toBeInTheDocument();
    expect(within(feedback).getByText('keep files short')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Project' })).toBeInTheDocument();
    expect(screen.getByText('Gone')).toHaveClass('broken-link');

    await user.click(within(feedback).getByText('Small files'));
    expect(await screen.findByText('Keep files short')).toBeInTheDocument();
    expect(screen.getByText('nowhere')).toHaveClass('broken-link');
    await user.click(screen.getByRole('link', { name: 'project-state' }));
    expect(await screen.findByText('Build state.')).toBeInTheDocument();
  });

  it('says what to do when there is nothing yet', async () => {
    serve([]);
    render(<MemoryView />);
    expect(await screen.findByText('Nothing in memory yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add facts from a session' })).toBeInTheDocument();
  });

  it('reports a failure to load instead of pretending there is nothing', async () => {
    vi.spyOn(memoarApi, 'listMemory').mockRejectedValue(new Error('Archive unreachable'));
    vi.spyOn(memoarApi, 'listMemoryFacts').mockResolvedValue({ items: [] });
    vi.spyOn(memoarApi, 'sessionFacets').mockResolvedValue({ sources: [], workspaces: [] });
    render(<MemoryView />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Archive unreachable');
  });

  it('says what the scanner found and lets a person review it', async () => {
    const flagged = document({ redactionStatus: 'findings', redactionFindings: ['api_key', 'api_key', 'email'] });
    serve([flagged]);
    vi.spyOn(memoarApi, 'getMemory').mockResolvedValue({ document: flagged, revisions: [revision('r1', 'The staging key is sk_live_0123456789abcdefghij.', '2026-08-20T00:00:00.000Z')] });
    const review = vi.spyOn(memoarApi, 'reviewMemory').mockResolvedValue(document({ redactionStatus: 'reviewed', redactionFindings: ['api_key', 'api_key', 'email'] }));
    const user = userEvent.setup();

    render(<MemoryView />);
    expect(await screen.findByText('Possible secrets')).toBeInTheDocument();
    await user.click(screen.getByText('/workspace/memoar/AGENTS.md'));
    expect(await screen.findByText('The scanner matched 3 things in this file.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Mark reviewed' }));
    expect(review).toHaveBeenCalledWith('doc-1', 'a'.repeat(64));
    expect(await screen.findAllByText('Mask reviewed')).toHaveLength(2);
    expect(screen.queryByText('Possible secrets')).not.toBeInTheDocument();
  });

  it('deletes a file only after a second, explicit click', async () => {
    serve([document()]);
    vi.spyOn(memoarApi, 'getMemory').mockResolvedValue({ document: document(), revisions: [revision('r1', 'Be terse.', '2026-08-20T00:00:00.000Z')] });
    const remove = vi.spyOn(memoarApi, 'deleteMemory').mockResolvedValue(undefined);
    const user = userEvent.setup();

    render(<MemoryView />);
    await user.click(await screen.findByText('/workspace/memoar/AGENTS.md'));
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(remove).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Delete from memoar' }));

    expect(remove).toHaveBeenCalledWith('doc-1');
    expect(await screen.findByText('Nothing in memory yet')).toBeInTheDocument();
  });

  it('lists saved facts under their project and edits one', async () => {
    const fact: MemoryFact = {
      id: 'fact-1', sessionId: 's-1', sessionTitle: 'Fix the ingest pipeline', workspace: '/workspace/memoar', topic: 'Raw bytes', kind: 'decision',
      markdown: 'Keep raw bytes before parsing.', turnStart: 0, turnEnd: 1, origin: 'manual', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
    };
    serve([], [fact]);
    const update = vi.spyOn(memoarApi, 'updateMemoryFact').mockResolvedValue({ ...fact, markdown: 'Keep raw bytes, always.' });
    const openSession = vi.fn();
    const user = userEvent.setup();

    render(<MemoryView onOpenSession={openSession} />);
    await user.click(await screen.findByText('Raw bytes'));
    expect(await screen.findByText(/From the session/u)).toHaveTextContent('Fix the ingest pipeline');

    // A fact with a span opens its session at those turns.
    await user.click(screen.getByRole('button', { name: 'Show source turns' }));
    expect(openSession).toHaveBeenCalledWith('s-1', { start: 0, end: 1 });

    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const box = screen.getByRole('textbox', { name: 'Fact' });
    await user.clear(box);
    await user.type(box, 'Keep raw bytes, always.');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(update).toHaveBeenCalledWith('fact-1', { markdown: 'Keep raw bytes, always.', topic: 'Raw bytes', kind: 'decision' });
    expect(await screen.findAllByText('Keep raw bytes, always.')).not.toHaveLength(0);
  });
});
