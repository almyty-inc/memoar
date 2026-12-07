import { describe, expect, it } from 'vitest';
import type { MemoryDocument, MemoryFact } from '../../lib/types';
import { NO_MEMORY_FILTERS, applyFilters, buildCatalog, catalogTotals, groupByProject } from './memory-catalog';

function document(path: string, overrides: Partial<MemoryDocument> = {}): MemoryDocument {
  return {
    id: path, scope: 'global', machineId: 'machine-1', path, title: path.split('/').at(-1)!, readers: ['claude-code'],
    contentHash: 'a'.repeat(64), capturedAt: '2026-12-06T00:00:00.000Z', changedAt: '2026-11-01T00:00:00.000Z',
    redactionStatus: 'clear', redactionFindings: [], ...overrides,
  };
}

const fact: MemoryFact = {
  id: 'fact-1', sessionId: 's-1', sessionTitle: 'Fix ingest', workspace: '/work/demo', topic: 'Raw bytes', kind: 'decision',
  markdown: 'Keep raw bytes.', turnStart: 0, turnEnd: 1, origin: 'manual', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
};

const documents = [
  document('/home/someone/.claude/CLAUDE.md'),
  document('/work/demo/AGENTS.md', { scope: 'project', workspacePath: '/work/demo', readers: ['codex', 'cursor'] }),
  document('/home/someone/.claude/projects/-work-demo/memory/MEMORY.md'),
  document('/home/someone/.claude/projects/-work-demo/memory/feedback_small.md', { changedAt: '2026-12-05T00:00:00.000Z' }),
  document('/home/someone/.claude/projects/-work-demo/memory/project_state.md'),
];

describe('the memory catalog', () => {
  const items = buildCatalog(documents, [fact], []);

  it('makes one row of a Claude Code memory folder, under its project', () => {
    const folder = items.find((item) => item.type === 'folder');
    expect(folder?.project.name).toBe('demo');
    expect(folder?.type === 'folder' && folder.documents.map((entry) => entry.title)).toEqual(['feedback_small.md', 'project_state.md']);
    expect(folder?.type === 'folder' && folder.index?.title).toBe('MEMORY.md');
    expect(folder?.changedAt).toBe('2026-12-05T00:00:00.000Z');
  });

  it('groups Global first, then projects by name', () => {
    expect(groupByProject(items).map((group) => group.project.name)).toEqual(['Global', 'demo']);
  });

  it('names and groups projects the way the session list does', () => {
    const worktree = document('/work/demo/.claude/worktrees/fix/AGENTS.md', { id: 'tree', scope: 'project', workspacePath: '/work/demo/.claude/worktrees/fix' });
    const grouped = groupByProject(buildCatalog([...documents, worktree], [fact], []));
    expect(grouped.map((group) => group.project.name)).toEqual(['Global', 'demo']);
    expect(grouped[1]!.items).toHaveLength(4);
    expect(grouped[1]!.project.path).toBe('/work/demo');
  });

  it('counts files, facts and projects for the header', () => {
    expect(catalogTotals(items)).toEqual({ files: 5, facts: 3, projects: 1 });
  });

  it('filters by agent, kind and search text', () => {
    expect(applyFilters(items, { ...NO_MEMORY_FILTERS, agent: 'codex' }).map((item) => item.key)).toEqual(['file:/work/demo/AGENTS.md']);
    expect(applyFilters(items, { ...NO_MEMORY_FILTERS, kind: 'fact' }).map((item) => item.key)).toEqual(['fact:fact-1']);
    expect(applyFilters(items, { ...NO_MEMORY_FILTERS, query: 'raw bytes' })).toHaveLength(1);
    expect(applyFilters(items, { ...NO_MEMORY_FILTERS, within: '7', cutoff: new Date('2026-11-30T00:00:00.000Z').valueOf() }).map((item) => item.type).sort())
      .toEqual(['fact', 'folder']);
  });
});
