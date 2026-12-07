import { useMemo, useState } from 'react';
import { AgentDot } from '../../components/AgentMark';
import { Button, EmptyState, PageHeader, formatRelative, plural } from '../../components/ui';
import type { ProjectSummary } from '../../lib/project-index';
import { formatCompact } from '../../lib/session-stats';
import { sourceLabel } from '../../lib/source-labels';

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
  const shown = useMemo(() => (projects ?? [])
    .filter((project) => showHidden || !project.hidden)
    .filter((project) => `${project.name} ${project.detectedName} ${project.paths.join(' ')}`.toLocaleLowerCase().includes(query.toLocaleLowerCase())), [projects, query, showHidden]);

  return (
    <div className="page projects-page">
      <PageHeader title="Projects" count={projects ? plural(projects.length - hiddenCount, 'project') : undefined}>
        {(projects?.length ?? 0) > 6 ? (
          <input className="filter-input" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Filter" aria-label="Filter projects" />
        ) : null}
        {hiddenCount ? (
          <Button size="sm" variant="ghost" onClick={() => setShowHidden((current) => !current)}>
            {showHidden ? 'Hide hidden projects' : `Show ${plural(hiddenCount, 'hidden project')}`}
          </Button>
        ) : null}
      </PageHeader>
      <p className="page-intro">memoar groups sessions by the folder they ran in. Worktrees and subfolders count toward their repository. Open a project to rename it or merge folders into it.</p>

      {projects === null ? <p className="loading-line" role="status">Loading projects</p> : projects.length === 0 ? (
        <EmptyState title="No projects yet." body="Projects appear once sessions from a folder are archived." />
      ) : (
        <div className="row-list project-list">
          <div className="row-head">
            <span className="row-main">Project</span>
            <span className="col-w-agents">Agents</span>
            <span className="col-w-sessions">Sessions</span>
            <span className="col-w-tokens">Tokens</span>
            <span className="col-w-sessions">Memory</span>
            <span className="col-w-updated">Active</span>
          </div>
          {shown.map((project) => (
            <button key={project.key} type="button" className="row row-button" onClick={() => onOpen(project)} title={project.paths.join('\n')}>
              <span className="row-stack">
                <strong>{project.name}{project.hidden ? <span className="muted"> (hidden)</span> : null}</strong>
                <span className="row-sub">
                  {project.name !== project.detectedName ? `${project.detectedName} · ` : ''}
                  {project.paths.length > 1 ? plural(project.paths.length, 'folder') : project.paths[0]}
                </span>
              </span>
              <span className="row-meta col-w-agents" aria-label={project.agents.map(sourceLabel).join(', ')}>
                {project.agents.slice(0, 4).map((agent) => <AgentDot key={agent} source={agent} />)}
              </span>
              <span className="row-meta col-w-sessions">{project.sessions.toLocaleString('en')}</span>
              <span className="row-meta col-w-tokens">{project.tokenCount ? formatCompact(project.tokenCount) : ''}</span>
              <span className="row-meta col-w-sessions">{memoryCounts.get(project.key) ?? ''}</span>
              <span className="row-meta col-w-updated">{formatRelative(project.lastActivityAt)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
