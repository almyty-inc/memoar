import type { Command } from '../components/command-search';
import { formatRelative } from '../components/ui';
import { saveTheme, type ThemeChoice } from '../lib/theme';
import { projectSlug, type ProjectSummary } from '../lib/project-index';
import { NO_PROJECT_KEY, projectName, projectPath } from '../lib/projects';
import { sourceLabel } from '../lib/source-labels';
import type { Machine, SessionSummary, ViewId } from '../lib/types';
import { requestSessionAction } from '../views/session-detail/session-actions';

const PLACES: Array<[ViewId, string, string?]> = [
  ['timeline', 'Sessions', 'home list'],
  ['projects', 'Projects', 'folders repositories'],
  ['memory', 'Memory', 'claude.md agents.md instructions facts'],
  ['agents', 'Connect agents', 'mcp integrate skill claude code codex cursor'],
  ['collections', 'Collections'],
  ['sharing', 'Shared', 'links transfers'],
  ['teams', 'Teams'],
  ['machines', 'Machines', 'sources capture'],
  ['onboarding', 'Get started', 'setup install login connect a machine'],
  ['import', 'Import', 'upload archive'],
  ['settings', 'Settings', 'api keys mcp redaction retention'],
];

/** Sessions per agent across every machine, most first, for the sidebar. */
export function agentCounts(machines: Machine[]): Array<{ source: string; label: string; count: number }> {
  const counts = new Map<string, { source: string; label: string; count: number }>();
  for (const source of machines.flatMap((machine) => machine.sources)) {
    const entry = counts.get(source.id) ?? { source: source.id, label: source.label, count: 0 };
    entry.count += source.sessionCount;
    counts.set(source.id, entry);
  }
  return [...counts.values()].filter((entry) => entry.count > 0).sort((left, right) => right.count - left.count);
}

/** Projects listed in the sidebar, by most recent activity. */
const SIDEBAR_PROJECTS = 6;

export interface ProjectLink { slug: string; key: string; name: string; count: number }

export function sidebarProjects(projects: ProjectSummary[] | null): ProjectLink[] {
  const listed = (projects ?? []).filter((project) => !project.hidden && project.key !== NO_PROJECT_KEY);
  const visible = listed.slice(0, SIDEBAR_PROJECTS);
  return visible.map((project) => {
    const title = project.shortName ?? project.name;
    const duplicate = visible.some((other) => other !== project && (other.shortName ?? other.name) === title);
    return { slug: projectSlug(project, listed), key: project.key, name: duplicate ? project.name : title, count: project.sessions };
  });
}

/** Recent sessions listed before anything is typed. The rest need a query. */
const RECENT = 6;

/**
 * A session as a result in the search box. A session found by its title and
 * again by its text has one id, so it is listed once.
 */
export function sessionCommand(session: SessionSummary, openSession: (session: SessionSummary) => void, needsQuery = false): Command {
  return {
    id: `session-${session.id}`,
    group: 'Sessions',
    label: () => session.title,
    keywords: `${session.sourceLabel} ${projectPath(session.workspace)}`,
    detail: `${projectName(session.workspace)} · ${session.sourceLabel} · ${formatRelative(session.updatedAt)}`,
    matchLabel: true,
    needsQuery,
    run: () => openSession(session),
  };
}

/**
 * Everything the search box can find without asking the archive, given where
 * the reader is: recent sessions by title, projects, places, actions, and the
 * Search page for whatever was typed.
 *
 * Actions on a session are offered only while one is open, and reach it as an
 * event, so the box does not need to hold the session's state.
 */
export function buildCommands({ sessions, openSessionId, navigate, openSession, searchFor, projects = null, openProject }: {
  sessions: SessionSummary[];
  openSessionId: string | undefined;
  navigate: (view: ViewId) => void;
  openSession: (session: SessionSummary) => void;
  searchFor: (query: string) => void;
  projects?: ProjectSummary[] | null;
  /** Opens a project's page by its address part. */
  openProject?: (slug: string) => void;
}): Command[] {
  const commands: Command[] = [];

  if (openSessionId) {
    const actions: Array<[string, string, () => void, string?]> = [
      ['convert-codex', `Continue in ${sourceLabel('codex')}`, () => requestSessionAction('convert', 'codex'), 'c'],
      ['convert-claude', `Continue in ${sourceLabel('claude-code')}`, () => requestSessionAction('convert', 'claude-code')],
      ['convert-agy', `Continue in ${sourceLabel('antigravity-cli')}`, () => requestSessionAction('convert', 'antigravity-cli')],
      ['memory', 'Save to memory', () => requestSessionAction('memory'), 'm'],
      ['export', 'Export session', () => requestSessionAction('export'), 'e'],
      ['share', 'Share session', () => requestSessionAction('share'), 's'],
      ['copy-id', 'Copy session id', () => requestSessionAction('copy-id'), 'y'],
      ['thinking', 'Show or hide thinking', () => requestSessionAction('thinking'), 't'],
      ['pin', 'Pin or unpin session', () => requestSessionAction('pin')],
      ['pack', 'Build a context pack', () => requestSessionAction('pack')],
    ];
    for (const [id, label, run, hint] of actions) {
      commands.push({ id: `action-${id}`, group: 'This session', label: () => label, run, ...(hint ? { hint } : {}), matchLabel: true });
    }
  }

  sessions.forEach((session, index) => { commands.push(sessionCommand(session, openSession, index >= RECENT)); });

  if (openProject) {
    const listed = (projects ?? []).filter((project) => !project.hidden && project.key !== NO_PROJECT_KEY);
    for (const project of listed) {
      commands.push({
        id: `project-${project.key}`,
        group: 'Projects',
        label: () => project.name,
        keywords: `${project.detectedName} ${project.paths.join(' ')}`,
        detail: `${project.sessions.toLocaleString('en')} ${project.sessions === 1 ? 'session' : 'sessions'}`,
        matchLabel: true,
        needsQuery: true,
        run: () => openProject(projectSlug(project, listed)),
      });
    }
  }

  for (const [view, label, keywords] of PLACES) {
    commands.push({ id: `go-${view}`, group: 'Go to', label: () => label, matchLabel: true, run: () => navigate(view), ...(keywords ? { keywords } : {}) });
  }

  const themes: Array<[ThemeChoice, string]> = [['system', 'Use the system theme'], ['light', 'Use the light theme'], ['dark', 'Use the dark theme']];
  for (const [choice, label] of themes) {
    commands.push({ id: `theme-${choice}`, group: 'Theme', label: () => label, keywords: 'appearance dark mode light mode', matchLabel: true, needsQuery: true, run: () => saveTheme(choice) });
  }

  commands.push({
    id: 'search-transcripts',
    group: 'Search',
    label: (query) => `Search all sessions for “${query}”`,
    always: true,
    hint: 'Enter',
    run: (query) => searchFor(query),
  });

  return commands;
}
