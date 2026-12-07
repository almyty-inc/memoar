import { openProject } from '../../app/project-nav';
import { AgentMark } from '../../components/AgentMark';
import { cn, formatNumber, formatTime, plural } from '../../components/ui';
import { isPlainClick } from '../../components/Shell';
import { projectOf } from '../../lib/projects';
import { compactionLabel } from '../../lib/relations';
import { formatCompact } from '../../lib/session-stats';
import type { SessionSummary } from '../../lib/types';
import { NoteCount } from './NoteCount';

/**
 * "Today", "Yesterday", or the weekday and date, measured from when the
 * archive was loaded rather than from a clock read during render.
 */
export function friendlyDate(date: string, asOf: number): string {
  const day = 24 * 60 * 60 * 1000;
  const startOfDay = (value: number) => Math.floor(value / day);
  const difference = startOfDay(asOf) - startOfDay(new Date(`${date}T12:00:00Z`).valueOf());
  if (difference === 0) return 'Today';
  if (difference === 1) return 'Yesterday';
  return new Intl.DateTimeFormat('en', { weekday: 'long', month: 'short', day: 'numeric' }).format(new Date(`${date}T12:00:00Z`));
}

/**
 * One session: the agent's mark, the title, what was asked, then project,
 * turns and time. A real link, so a modified click opens a new tab, and a
 * plain click shows it beside the list.
 */
export function SessionRow({ session, machineName, selected, onOpen, onPrefetch }: {
  session: SessionSummary;
  machineName?: string | undefined;
  selected: boolean;
  onOpen: (session: SessionSummary) => void;
  onPrefetch?: ((sessionId: string) => void) | undefined;
}) {
  const preview = session.summary.trim();
  const project = projectOf(session.workspace);
  return (
    <a
      href={`/sessions/${encodeURIComponent(session.id)}`}
      className={cn('session-row', selected && 'row-selected')}
      aria-current={selected ? 'true' : undefined}
      onMouseEnter={() => onPrefetch?.(session.id)}
      onFocus={() => onPrefetch?.(session.id)}
      onClick={(event) => {
        if (!isPlainClick(event)) return;
        event.preventDefault();
        onOpen(session);
      }}
    >
      <AgentMark source={session.source} label={session.sourceLabel} />
      <span className="session-row-body">
        <span className="sr-only">{session.sourceLabel}: </span>
        <span className="session-row-title">{session.title}</span>
        {preview && preview !== session.title ? <span className="session-row-preview">{preview}</span> : null}
        <span className="session-row-meta">
          {/* A click on the project opens its page. The row's own link stays
              the keyboard path, and the session header's chip is a button. */}
          <span className="session-row-project" title={`${project.path}. Open the project`}
            onClick={(event) => { if (!isPlainClick(event)) return; event.preventDefault(); event.stopPropagation(); openProject(project.key); }}>
            {project.name}{project.context ? <span className="project-context">{project.context}</span> : null}
          </span>
          <span title={`${formatNumber(session.turnCount)} turns`}>{formatCompact(session.turnCount)} {session.turnCount === 1 ? 'turn' : 'turns'}</span>
          {session.tokenCount ? <span title={`${formatNumber(session.tokenCount)} tokens in and out`}>{formatCompact(session.tokenCount)} {session.tokenCount === 1 ? 'token' : 'tokens'}</span> : null}
          {session.compactionCount ? <span>{compactionLabel(session.compactionCount)}</span> : null}
          {session.subagentCount ? <span>{plural(session.subagentCount, 'subagent')}</span> : null}
          <NoteCount count={session.noteCount} />
          {machineName ? <span>{machineName}</span> : null}
          <span>{formatTime(session.updatedAt)}</span>
        </span>
      </span>
    </a>
  );
}
