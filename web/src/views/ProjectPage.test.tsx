import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { groupProjects, type ProjectSummary } from '../lib/project-index';
import type { SessionSummary } from '../lib/types';
import { ProjectPage } from './projects/ProjectPage';
import { ProjectsView } from './projects/ProjectsView';

function project(key: string, name: string, extra: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    key, name, detectedName: name, paths: [key], sessions: 4, lastActivityAt: '2026-12-01T10:00:00.000Z',
    agents: ['claude-code', 'codex'], tokenCount: 1_234_567, branches: ['main'], hidden: false, ...extra,
  };
}

const session: SessionSummary = {
  id: 's1', title: 'Fix login', summary: '', source: 'codex', sourceLabel: 'Codex CLI', workspace: '/w/memoar',
  createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', turnCount: 12, tokenCount: 5000, redactionStatus: 'clear',
};

describe('the projects list', () => {
  it('keeps duplicate names short, distinguishes folders and omits empty columns', () => {
    const paths = ['/home/[REDACTED_USER]/workspace/demo', '/Users/example/workspace/demo', '/memoar/no-workspace'];
    const projects = groupProjects(paths.map((path) => ({ path, sessions: 1, lastActivityAt: '2026-01-01', agents: ['codex'] })));
    const { container } = render(<ProjectsView projects={projects} memoryCounts={new Map()} onOpen={vi.fn()} />);
    expect(screen.getAllByText('demo')).toHaveLength(2);
    expect(screen.getByText('~/workspace/demo')).toBeInTheDocument();
    expect(screen.getByText('/Users/example/workspace/demo')).toBeInTheDocument();
    expect(screen.getAllByText('Codex CLI')).toHaveLength(3);
    expect(container.textContent).not.toMatch(/REDACTED_USER|no-workspace|Memory files/u);
  });

  it('shows each project with its figures and opens it', () => {
    const onOpen = vi.fn();
    const memoar = project('/w/memoar', 'memoar');
    render(<ProjectsView projects={[memoar, project('/w/secret', 'secret', { hidden: true })]} memoryCounts={new Map([['/w/memoar', 3]])} onOpen={onOpen} />);
    expect(screen.getByText('1 project')).toBeInTheDocument();
    expect(screen.queryByText('secret')).not.toBeInTheDocument();
    expect(screen.getByText('1.2M')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /memoar/ }));
    expect(onOpen).toHaveBeenCalledWith(memoar);
    fireEvent.click(screen.getByRole('button', { name: 'Show 1 hidden project' }));
    expect(screen.getByText('secret')).toBeInTheDocument();
  });
});

describe('a project page', () => {
  const memoar = project('/w/memoar', 'Memoar app', { detectedName: 'memoar' });
  const other = project('/old/memoar-v1', 'memoar-v1', { paths: ['/old/memoar-v1'] });

  function view(onUpdate = vi.fn().mockResolvedValue(undefined)) {
    const loadSessions = vi.fn().mockResolvedValue({ groups: [{ date: '2026-12-01', sessions: [session, { ...session, id: 's2', title: 'Elsewhere', workspace: '/w/memoar-other' }] }], total: 2, nextCursor: null });
    render(<ProjectPage project={memoar} projects={[memoar, other]} memory={[]} machines={[]} onBack={vi.fn()} onOpenSession={vi.fn()} onOpenMemory={vi.fn()} onUpdate={onUpdate} loadSessions={loadSessions} />);
    return { onUpdate, loadSessions };
  }

  it('shows the chosen name, the detected one, and only its own sessions', async () => {
    const { loadSessions } = view();
    expect(screen.getByRole('heading', { name: 'Memoar app' })).toBeInTheDocument();
    expect(screen.getByText('Detected as memoar')).toBeInTheDocument();
    expect(await screen.findByText('Fix login')).toBeInTheDocument();
    expect(screen.queryByText('Elsewhere')).not.toBeInTheDocument();
    expect(loadSessions).toHaveBeenCalledWith({ workspace: '/w/memoar' }, null);
  });

  it('renames, merges another project in, and hides', async () => {
    const { onUpdate } = view();
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Memoar' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith('/w/memoar', { displayName: 'Memoar' }));

    fireEvent.click(screen.getByRole('button', { name: 'Merge with…' }));
    fireEvent.change(screen.getByLabelText('Project to merge'), { target: { value: '/old/memoar-v1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Merge projects' }));
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith('/w/memoar', { addAliases: ['/old/memoar-v1'] }));

    fireEvent.click(screen.getByRole('button', { name: 'Hide project' }));
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith('/w/memoar', { hidden: true }));
  });

  it('clears a name set back to the detected one', async () => {
    const { onUpdate } = view();
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'memoar' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith('/w/memoar', { displayName: null }));
  });
});
