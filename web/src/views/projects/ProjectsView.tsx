import { displayFolder, NO_PROJECT_KEY } from '../../lib/projects';
import { useMemo, useState } from 'react';
import { Button, EmptyState, PageHeader, formatRelative, plural } from '../../components/ui';
import type { ProjectSummary } from '../../lib/project-index';
import { formatCompact } from '../../lib/session-stats';
import { sourceLabel } from '../../lib/source-labels';

function location(project: ProjectSummary): string {
  if (project.key === NO_PROJECT_KEY) return 'Sessions without a project folder';
  return displayFolder(project.key.replace(/\/\*$/u, ''));
}

/**
 * Every project, most recently active first: how much happened in it, with
 * which agents, and how many instruction files it has. A row opens the
 * project's page.
 */
export function ProjectsView({ projects, memoryCounts, onOpen }: {
  /** Null while the archive is answering. */
  projects: ProjectSummary[] | null;
  /** Instruction files per project key. */
  memoryCounts: ReadonlyMap<string, number>;
  onOpen: (project: ProjectSummary) => void;
}) {
  const [query, setQuery] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  const hiddenCount = projects?.filter((project) => project.hidden).length ?? 0;
  const showMemory = projects?.some((project) => memoryCounts.get(project.key) && (showHidden || !project.hidden));
  const shown = useMemo(() => (projects ?? [])
    .filter((project) => showHidden || !project.hidden)
    .filter((project) => [project.name, project.detectedName, location(project), ...project.paths.map(displayFolder), ...project.agents.map(sourceLabel)].some((value) => value.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))), [projects, query, showHidden]);

  return (
    <div className="page projects-page">
      <PageHeader title="Projects" count={projects ? plural(shown.length, 'project') : undefined}>
        {(projects?.length ?? 0) > 6 ? (
          <input className="filter-input" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Project, folder or agent" aria-label="Filter projects" />
        ) : null}
        {hiddenCount ? (
          <Button size="sm" variant="ghost" onClick={() => setShowHidden((current) => !current)}>
            {showHidden ? 'Hide hidden projects' : `Show ${plural(hiddenCount, 'hidden project')}`}
          </Button>
        ) : null}
      </PageHeader>

      {projects === null ? <p className="loading-line" role="status">Loading projects</p> : projects.length === 0 ? (
        <EmptyState title="No projects yet." body="Projects appear once sessions from a folder are archived." />
      ) : (
        shown.length === 0 ? <p className="empty-note">No matching projects.</p> :
        <div className="row-list project-list">
          <div className="row-head">
            <span className="row-main">Project</span>
            <span className="col-w-agents">Agents</span>
            <span className="col-w-sessions">Sessions</span>
            <span className="col-w-tokens">Tokens</span>
            {showMemory ? <span className="col-w-sessions">Memory files</span> : null}
            <span className="col-w-updated">Last active</span>
          </div>
          {shown.map((project) => (
            <button key={project.key} type="button" className="row row-button" onClick={() => onOpen(project)} title={location(project)}>
              <span className="row-stack">
                <strong>{displayFolder(project.shortName ?? project.name)}{project.hidden ? <span className="muted"> (hidden)</span> : null}</strong>
                <span className="row-sub">
                  {location(project)}
                  {project.paths.length > 1 && project.key !== NO_PROJECT_KEY ? ` · ${plural(project.paths.length, 'folder')}` : ''}
                </span>
              </span>
              <span className="row-meta col-w-agents">{project.agents.map(sourceLabel).join(', ') || 'Unknown'}</span>
              <span className="row-meta col-w-sessions">{project.sessions.toLocaleString('en')}</span>
              <span className="row-meta col-w-tokens">{project.tokenCount ? formatCompact(project.tokenCount) : '–'}</span>
              {showMemory ? <span className="row-meta col-w-sessions">{memoryCounts.get(project.key) ?? 0}</span> : null}
              <span className="row-meta col-w-updated">{formatRelative(project.lastActivityAt)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
