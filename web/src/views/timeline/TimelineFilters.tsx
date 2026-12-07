import { AgentDot } from '../../components/AgentMark';
import { Button, plural } from '../../components/ui';
import type { WireSessionFacets } from '../../lib/api/wire';
import { sourceLabel } from '../../lib/source-labels';
import type { Machine, SessionSummary } from '../../lib/types';
import { groupProjects, projectOptions, type ProjectOption, type ProjectPathStats, type ProjectSummary } from '../../lib/project-index';
import { projectOf } from '../../lib/projects';

export interface Filters {
  source: string;
  workspace: string;
  /** Days back, or 'all'. */
  within: string;
  /** Stamped when the range is chosen, so render never reads the clock. */
  cutoff: number | null;
}

export const NO_FILTERS: Filters = { source: 'all', workspace: 'all', within: 'all', cutoff: null };

const RANGES: Array<[string, string]> = [
  ['all', 'Any time'],
  ['7', 'Last 7 days'],
  ['30', 'Last 30 days'],
  ['90', 'Last 90 days'],
];

export function isFiltered(filters: Filters): boolean {
  return filters.source !== 'all' || filters.workspace !== 'all' || filters.within !== 'all';
}

/**
 * Every agent the archive holds sessions from, not only those on the page.
 *
 * The archive's facets list them all. Until those arrive, the machines list
 * stands in: it counts sessions per source for the whole archive, and
 * sessions already loaded add sources no machine reports, such as imports.
 */
export function sourceOptions(machines: Machine[], sessions: SessionSummary[], chosen: string, facets?: WireSessionFacets | null): Array<[string, string]> {
  const options = new Map<string, string>();
  for (const entry of facets?.sources ?? []) options.set(entry.source, entry.sourceLabel);
  for (const machine of facets ? [] : machines) {
    for (const source of machine.sources) {
      if (source.sessionCount > 0 && !options.has(source.id)) options.set(source.id, sourceLabel(source.id));
    }
  }
  for (const session of sessions) {
    if (!options.has(session.source)) options.set(session.source, session.sourceLabel);
  }
  if (chosen !== 'all' && !options.has(chosen)) options.set(chosen, sourceLabel(chosen));
  return [...options].sort(([, left], [, right]) => left.localeCompare(right));
}

/**
 * Every project in the archive, plus the one chosen.
 *
 * The archive's facets list them all, so a project whose sessions are all
 * older than the loaded page is still offered. Until they arrive, the
 * projects among the loaded sessions stand in.
 */
export function workspaceOptions(sessions: SessionSummary[], chosen: string, facets?: WireSessionFacets | null, known?: ProjectSummary[] | null): { options: ProjectOption[]; paths: Map<string, string[]> } {
  if (known) {
    // The archive's projects: the same names and counts as the sidebar.
    const options = projectOptions(known, true);
    if (chosen !== 'all' && !options.some((option) => option.value === chosen)) options.push({ value: chosen, label: projectOf(chosen).name });
    return { options, paths: new Map(known.map((project) => [project.key, project.paths])) };
  }
  const stats = new Map<string, ProjectPathStats>();
  for (const entry of facets?.workspaces ?? []) stats.set(entry.path, { path: entry.path, sessions: entry.sessions, lastActivityAt: entry.lastUpdatedAt });
  for (const session of sessions) if (!stats.has(session.workspace)) stats.set(session.workspace, { path: session.workspace, sessions: 0, lastActivityAt: session.updatedAt });
  const projects = groupProjects([...stats.values()]);
  // Counts come from the archive only. Counted from a loaded page they would
  // be too low and read as fact.
  const options = projectOptions(projects, Boolean(facets));
  if (chosen !== 'all' && !options.some((option) => option.value === chosen)) options.push({ value: chosen, label: projectOf(chosen).name });
  return { options, paths: new Map(projects.map((project) => [project.key, project.paths])) };
}

/** A compact row of plain dropdowns, each with a name a screen reader can say. */
export function TimelineFilters({ sources, workspaces, filters, onChange, shown }: {
  sources: Array<[string, string]>;
  workspaces: ProjectOption[];
  filters: Filters;
  onChange: (filters: Filters) => void;
  /** How many sessions the archive says match, once it has answered. */
  shown: number | null;
}) {

  const chooseRange = (value: string) => {
    const days = Number(value);
    onChange({ ...filters, within: value, cutoff: value === 'all' || !Number.isFinite(days) ? null : Date.now() - days * 24 * 60 * 60 * 1000 });
  };

  return (
    <section className="list-toolbar" aria-label="Session filters">
      {/* Pills with the agent's colour. The active one is solid ink. */}
      <div className="chips" role="group" aria-label="Filter by agent">
        <button type="button" className="chip" aria-pressed={filters.source === 'all'} onClick={() => onChange({ ...filters, source: 'all' })}>All</button>
        {sources.map(([value, label]) => (
          <button key={value} type="button" className="chip" aria-pressed={filters.source === value} onClick={() => onChange({ ...filters, source: filters.source === value ? 'all' : value })}>
            <AgentDot source={value} />{label}
          </button>
        ))}
      </div>
      <label>
        <span className="sr-only">Filter by project</span>
        <select className="select-plain" value={filters.workspace} onChange={(event) => onChange({ ...filters, workspace: event.target.value })}>
          <option value="all">All projects</option>
          {workspaces.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}{option.count === undefined ? '' : ` (${option.count})`}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span className="sr-only">Filter by date</span>
        <select className="select-plain" value={filters.within} onChange={(event) => chooseRange(event.target.value)}>
          {RANGES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      {isFiltered(filters) ? (
        <>
          {shown === null ? null : <span className="meta">{plural(shown, 'match', 'matches')}</span>}
          <Button size="sm" variant="ghost" onClick={() => onChange(NO_FILTERS)}>Clear</Button>
        </>
      ) : null}
    </section>
  );
}
