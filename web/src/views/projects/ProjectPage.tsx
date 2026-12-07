import { ArrowLeft } from 'lucide-react';
import { AgentDot } from '../../components/AgentMark';
import { Button, EmptyState, formatRelative, formatNumber } from '../../components/ui';
import type { ProjectPatch } from '../../lib/api/client-projects';
import type { ProjectSummary } from '../../lib/project-index';
import { formatCompact } from '../../lib/session-stats';
import { sourceLabel } from '../../lib/source-labels';
import type { Machine, MemoryDocument, SessionSummary } from '../../lib/types';
import { ProjectHeader } from './ProjectHeader';
import { ProjectSessions, type LoadProjectSessions } from './ProjectSessions';

/**
 * One project: what it is called and which folders it is, its figures, its
 * sessions from every folder, and the instruction files agents read in it.
 */
export function ProjectPage({ project, projects, memory, machines, onBack, onOpenSession, onOpenMemory, onUpdate, loadSessions }: {
  /** Undefined when the address names no project the archive knows. */
  project: ProjectSummary | undefined;
  projects: ProjectSummary[];
  /** This project's instruction files, or null while they load. */
  memory: MemoryDocument[] | null;
  machines: Machine[];
  onBack: () => void;
  onOpenSession: (session: SessionSummary) => void;
  onOpenMemory: () => void;
  onUpdate: (key: string, patch: ProjectPatch) => Promise<void>;
  loadSessions?: LoadProjectSessions;
}) {
  if (!project) {
    return (
      <div className="page project-page">
        <EmptyState title="No project by that name." body="It may have been renamed or merged into another project." action={<Button size="sm" onClick={onBack}>All projects</Button>} />
      </div>
    );
  }
  const others = projects.filter((other) => other.key !== project.key);
  return (
    <div className="page project-page">
      <Button size="sm" variant="ghost" className="project-back" onClick={onBack}><ArrowLeft size={14} aria-hidden="true" /> All projects</Button>
      <ProjectHeader key={project.key} project={project} others={others} onUpdate={(patch) => onUpdate(project.key, patch)} />

      <dl className="stat-strip project-stats" aria-label="Project figures">
        <div className="stat"><dt>Sessions</dt><dd><strong className="stat-value">{formatNumber(project.sessions)}</strong></dd></div>
        <div className="stat"><dt>Tokens</dt><dd><strong className="stat-value">{project.tokenCount ? formatCompact(project.tokenCount) : 'None recorded'}</strong><span className="stat-detail">input and output</span></dd></div>
        <div className="stat">
          <dt>Agents</dt>
          <dd className="project-agents">{project.agents.length ? project.agents.map((agent) => <span key={agent}><AgentDot source={agent} />{sourceLabel(agent)}</span>) : <span className="stat-detail">Not recorded</span>}</dd>
        </div>
        <div className="stat"><dt>Memory files</dt><dd><strong className="stat-value">{memory === null ? '…' : memory.length}</strong></dd></div>
        <div className="stat"><dt>Last active</dt><dd><strong className="stat-value">{formatRelative(project.lastActivityAt)}</strong></dd></div>
      </dl>

      <section className="section" aria-labelledby="project-sessions">
        <div className="section-head"><h2 className="section-title" id="project-sessions">Sessions</h2></div>
        <ProjectSessions projectKey={project.key} paths={project.paths} machines={machines} onOpen={onOpenSession} {...(loadSessions ? { load: loadSessions } : {})} />
      </section>

      <section className="section" aria-labelledby="project-memory">
        <div className="section-head">
          <h2 className="section-title" id="project-memory">Memory</h2>
          <Button size="sm" variant="ghost" onClick={onOpenMemory}>Open Memory</Button>
        </div>
        {memory === null ? <p className="loading-line" role="status">Loading memory files</p> : memory.length === 0 ? (
          <p className="empty-note">No instruction files captured for this project.</p>
        ) : (
          <ul className="row-list">
            {memory.map((document) => (
              <li key={document.id} className="row">
                <span className="row-stack"><strong>{document.title}</strong><span className="row-sub mono">{document.path}</span></span>
                <span className="row-meta">{formatRelative(document.capturedAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
