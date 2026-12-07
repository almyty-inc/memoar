import { claudeMemoryLocation, isNoWorkspace, projectForClaudeDir, projectOf } from '../../lib/projects';
import type { MemoryDocument, MemoryFact } from '../../lib/types';

/** What kind of thing a row is, in the words the Type filter uses. */
export type MemoryKind = 'instructions' | 'agent-memory' | 'rules' | 'fact';

export const KIND_LABELS: Readonly<Record<MemoryKind, string>> = {
  instructions: 'Instructions',
  'agent-memory': 'Agent memory',
  rules: 'Rules and skills',
  fact: 'Notes and facts',
};

/** The author filter's key for a fact: one person, key or agent, or nobody recorded. */
export function authorKey(fact: MemoryFact): string {
  return fact.author ? `${fact.author.kind}:${fact.author.id}` : 'unknown';
}

export interface MemoryProject {
  key: string;
  name: string;
  /** The full path, for the tooltip. Null when the archive cannot know it. */
  path: string | null;
}

export const GLOBAL_PROJECT: MemoryProject = { key: 'global', name: 'Global', path: null };
const NO_PROJECT: MemoryProject = { key: 'none', name: 'No project', path: null };

export type MemoryItem =
  | { type: 'file'; key: string; kind: 'instructions' | 'rules'; project: MemoryProject; document: MemoryDocument; changedAt: string; agents: string[]; machineId: string }
  | { type: 'folder'; key: string; kind: 'agent-memory'; project: MemoryProject; folder: string; documents: MemoryDocument[]; index: MemoryDocument | null; changedAt: string; agents: string[]; machineId: string }
  | { type: 'fact'; key: string; kind: 'fact'; project: MemoryProject; fact: MemoryFact; changedAt: string; agents: string[] };

/** When the content last changed. Older archives only know the sync time. */
export function changedAtOf(document: MemoryDocument): string {
  return document.changedAt ?? document.capturedAt;
}

function latest(values: string[]): string {
  return values.reduce((left, right) => (right > left ? right : left), '');
}

/**
 * The project a path belongs to, as the session list and the Projects page
 * name it: worktrees and subfolders fold into their repository, and the
 * reader's renames and merges apply.
 */
function projectOfPath(path: string): MemoryProject {
  const project = projectOf(path);
  // A group of agent task folders has a pattern for a key, not a folder.
  return { key: `project:${project.key}`, name: project.name, path: project.key.endsWith('/*') ? path : project.key };
}

function kindOfPath(path: string): 'instructions' | 'rules' {
  return /[\\/](rules|skills|steering)[\\/]|\.mdc$|\.(cursor|windsurf|cline|roo)rules$|[\\/]SKILL\.md$/u.test(path) ? 'rules' : 'instructions';
}

/**
 * Every row the memory list can show.
 *
 * A Claude Code memory folder is one row: its MEMORY.md index and the entry
 * files beside it belong together, under the project the folder is named for.
 */
export function buildCatalog(documents: MemoryDocument[], facts: MemoryFact[], knownWorkspaces: Iterable<string>): MemoryItem[] {
  const known = [...new Set([...knownWorkspaces, ...documents.flatMap((document) => (document.workspacePath ? [document.workspacePath] : []))])];
  const items: MemoryItem[] = [];
  const folders = new Map<string, MemoryDocument[]>();

  for (const document of documents) {
    const location = claudeMemoryLocation(document.path);
    if (location) {
      const key = `${document.machineId}:${location.folder}`;
      folders.set(key, [...(folders.get(key) ?? []), document]);
      continue;
    }
    const project = document.workspacePath && !isNoWorkspace(document.workspacePath) ? projectOfPath(document.workspacePath) : GLOBAL_PROJECT;
    items.push({ type: 'file', key: `file:${document.id}`, kind: kindOfPath(document.path), project, document, changedAt: changedAtOf(document), agents: document.readers, machineId: document.machineId });
  }

  for (const [key, entries] of folders) {
    const location = claudeMemoryLocation(entries[0]!.path)!;
    const owner = projectForClaudeDir(location.projectDir, known);
    const project = owner.workspace ? projectOfPath(owner.workspace) : { key: `claude:${location.projectDir}`, name: owner.name, path: null };
    const index = entries.find((entry) => claudeMemoryLocation(entry.path)?.file === 'MEMORY.md') ?? null;
    items.push({
      type: 'folder', key: `folder:${key}`, kind: 'agent-memory', project, folder: location.folder,
      documents: entries.filter((entry) => entry !== index).sort((left, right) => left.path.localeCompare(right.path)),
      index, changedAt: latest(entries.map(changedAtOf)), agents: ['claude-code'], machineId: entries[0]!.machineId,
    });
  }

  for (const fact of facts) {
    const project = fact.workspace && !isNoWorkspace(fact.workspace) ? projectOfPath(fact.workspace) : NO_PROJECT;
    // The agent of the session it was written about, so the agent chips find
    // notes as well as files.
    items.push({ type: 'fact', key: `fact:${fact.id}`, kind: 'fact', project, fact, changedAt: fact.updatedAt, agents: fact.source ? [fact.source] : [] });
  }
  return items;
}

export interface MemoryFilters {
  project: string;
  agent: string;
  kind: string;
  /** Days back, or 'all'. */
  within: string;
  /** Stamped when the range is chosen, so render never reads the clock. */
  cutoff: number | null;
  query: string;
  /** An `authorKey`, or 'all'. Only notes and facts have authors, so any other value keeps them alone. */
  author: string;
}

export const NO_MEMORY_FILTERS: MemoryFilters = { project: 'all', agent: 'all', kind: 'all', within: 'all', cutoff: null, query: '', author: 'all' };

export function isMemoryFiltered(filters: MemoryFilters): boolean {
  return filters.project !== 'all' || filters.agent !== 'all' || filters.kind !== 'all' || filters.within !== 'all'
    || filters.author !== 'all' || filters.query.trim() !== '';
}

function searchText(item: MemoryItem): string {
  if (item.type === 'file') return `${item.document.title} ${item.document.path}`;
  if (item.type === 'folder') return `${item.folder} ${item.documents.map((document) => document.title).join(' ')}`;
  return `${item.fact.topic ?? ''} ${item.fact.markdown} ${item.fact.sessionTitle ?? ''} ${item.fact.author?.name ?? ''}`;
}

function matchesAuthor(item: MemoryItem, author: string): boolean {
  return author === 'all' || (item.type === 'fact' && authorKey(item.fact) === author);
}

/** The rows a set of filters keeps. `skip` leaves one filter out, for counting its options. */
export function applyFilters(items: MemoryItem[], filters: MemoryFilters, skip?: keyof MemoryFilters): MemoryItem[] {
  const query = filters.query.trim().toLocaleLowerCase();
  return items.filter((item) => (skip === 'project' || filters.project === 'all' || item.project.key === filters.project)
    && (skip === 'agent' || filters.agent === 'all' || item.agents.includes(filters.agent))
    && (skip === 'kind' || filters.kind === 'all' || item.kind === filters.kind)
    && (skip === 'within' || filters.cutoff === null || new Date(item.changedAt).valueOf() >= filters.cutoff)
    && (skip === 'author' || matchesAuthor(item, filters.author))
    && (!query || searchText(item).toLocaleLowerCase().includes(query)));
}

/** Global first, then projects by name, then facts with no project. */
export function groupByProject(items: MemoryItem[]): { project: MemoryProject; items: MemoryItem[] }[] {
  const groups = new Map<string, { project: MemoryProject; items: MemoryItem[] }>();
  for (const item of items) {
    const group = groups.get(item.project.key) ?? { project: item.project, items: [] };
    group.items.push(item);
    groups.set(item.project.key, group);
  }
  const rank = (project: MemoryProject) => (project.key === GLOBAL_PROJECT.key ? 0 : project.key === NO_PROJECT.key ? 2 : 1);
  return [...groups.values()]
    .sort((left, right) => rank(left.project) - rank(right.project) || left.project.name.localeCompare(right.project.name))
    .map((group) => ({ ...group, items: [...group.items].sort((left, right) => right.changedAt.localeCompare(left.changedAt)) }));
}

/** Options with how many rows each would show, given the other filters. */
export function countBy<T extends string>(items: MemoryItem[], pick: (item: MemoryItem) => T[]): Map<T, number> {
  const counts = new Map<T, number>();
  for (const item of items) for (const value of new Set(pick(item))) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

/** Files, facts and projects, for the page header. */
export function catalogTotals(items: MemoryItem[]): { files: number; facts: number; projects: number } {
  let files = 0;
  let facts = 0;
  for (const item of items) {
    if (item.type === 'file') files += 1;
    if (item.type === 'folder') { files += item.documents.length + (item.index ? 1 : 0); facts += item.documents.length; }
    if (item.type === 'fact') facts += 1;
  }
  const projects = new Set(items.map((item) => item.project.key).filter((key) => key !== GLOBAL_PROJECT.key && key !== NO_PROJECT.key)).size;
  return { files, facts, projects };
}
