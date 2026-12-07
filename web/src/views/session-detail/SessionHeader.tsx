import { ArrowLeft, FolderGit2, GitBranch, MoreHorizontal } from 'lucide-react';
import { openProject } from '../../app/project-nav';
import { agentTone } from '../../components/AgentMark';
import { Menu, type MenuItem } from '../../components/Menu';
import { Button, IconButton, cn, formatDate, formatTime } from '../../components/ui';
import { projectOf } from '../../lib/projects';
import type { SessionStats, SessionSummary } from '../../lib/types';
import { useWidth } from './use-width';

/** When it started, and when it ended if that was another moment. */
function when(stats: SessionStats, session: SessionSummary): string {
  const start = stats.firstTurnAt ?? session.createdAt;
  const end = stats.complete ? stats.lastTurnAt ?? session.updatedAt : session.updatedAt;
  const started = `${formatDate(start)} ${formatTime(start)}`;
  if (end === start) return started;
  const sameDay = new Date(start).toDateString() === new Date(end).toDateString();
  return sameDay ? `${started} to ${formatTime(end)}` : `${started} to ${formatDate(end)} ${formatTime(end)}`;
}

/**
 * How many of the secondary actions keep a button at a header width. Below
 * 900 pixels Save to memory and Export move into More, below 640 Share does
 * too. Continue in… and More always stay. Unmeasured counts as wide.
 */
export function visibleActions(width: number | null): 'all' | 'share' | 'none' {
  if (width === null || width >= 900) return 'all';
  return width >= 640 ? 'share' : 'none';
}

/**
 * Which project, the title and when. The top row holds the chips, which wrap
 * across the width, and the actions on the right. The title has the whole
 * width below them, and the date range sits under it. The project is the
 * first and largest chip because it is the first question a reader has, and
 * it opens the project's page. Actions that do not fit move into More.
 */
export function SessionHeader({ session, stats, machineName, busyAction, pinned, collectionsAvailable, showThinking, onShowThinking, onBack, onShare, onExport, onConvert, onPack, onCollection, onPin, onCopyId, onDelete, onSaveToMemory }: {
  session: SessionSummary;
  stats: SessionStats;
  machineName: string | null;
  busyAction: string | null;
  pinned: boolean;
  collectionsAvailable: boolean;
  showThinking: boolean;
  onShowThinking: (value: boolean) => void;
  onBack: () => void;
  onShare: () => void;
  onExport: () => void;
  onConvert: () => void;
  onPack: () => void;
  onCollection: () => void;
  onPin: () => void;
  onCopyId: () => void;
  onDelete: () => void;
  /** Opens Save to memory. Optional so callers without it still render. */
  onSaveToMemory?: (() => void) | undefined;
}) {
  const [headerRef, width] = useWidth<HTMLElement>();
  const shown = visibleActions(width);
  const project = projectOf(session.workspace);
  const models = stats.models.length ? stats.models : session.model ? [session.model] : [];
  const exporting = busyAction === 'export';
  const moved: MenuItem[] = [
    ...(shown !== 'all' && onSaveToMemory ? [{ label: 'Save to memory', onSelect: onSaveToMemory }] : []),
    ...(shown === 'none' ? [{ label: 'Share', onSelect: onShare }] : []),
    ...(shown !== 'all' ? [{ label: exporting ? 'Exporting' : 'Export', onSelect: onExport, disabled: exporting }] : []),
  ];
  return (
    <header ref={headerRef} className={cn('session-header', shown !== 'all' && 'session-header-compact')}>
      <div className="session-header-top">
        <IconButton className="session-back" label="Back to sessions" title="Back to sessions (Esc)" onClick={onBack}><ArrowLeft size={16} /></IconButton>
        <div className="session-tags">
          <button type="button" className="tag project-tag" title={`${project.path}. Open the project`} onClick={() => openProject(project.key)}>
            <FolderGit2 size={14} aria-hidden="true" />
            <span className="sr-only">Project </span>{project.name}
            {project.context ? <span className="project-context">{project.context}</span> : null}
          </button>
          {session.branch ? <span className="tag mono-tag" title="Branch"><GitBranch size={12} aria-hidden="true" />{session.branch}</span> : null}
          <span className={cn('tag', `agent-${agentTone(session.source)}`)}>{session.sourceLabel}</span>
          {models.slice(0, 2).map((model) => <span className="tag mono-tag" key={model}>{model}</span>)}
          {models.length > 2 ? <span className="tag" title={models.slice(2).join(', ')}>+{models.length - 2} models</span> : null}
          {machineName ? <span className="tag">{machineName}</span> : null}
          {pinned ? <span className="tag">Pinned</span> : null}
        </div>
        <div className="session-actions" role="group" aria-label="Session actions">
          {shown === 'all' && onSaveToMemory ? <Button size="sm" title="Save to memory (m)" onClick={onSaveToMemory}>Save to memory</Button> : null}
          {shown !== 'none' ? <Button size="sm" title="Share (s)" onClick={onShare}>Share</Button> : null}
          {shown === 'all' ? (
            <Button size="sm" title="Export (e)" disabled={exporting} onClick={onExport}>{exporting ? 'Exporting' : 'Export'}</Button>
          ) : null}
          <Button size="sm" variant="primary" title="Continue in another agent (c)" onClick={onConvert}>Continue in…</Button>
          <Menu
            label="More actions"
            trigger={<MoreHorizontal size={15} aria-hidden="true" />}
            items={[
              ...moved,
              { label: 'Preview context pack', onSelect: onPack },
              { label: collectionsAvailable ? 'Add to collection' : 'Add to collection (none yet)', onSelect: onCollection, disabled: !collectionsAvailable },
              { label: pinned ? 'Unpin session' : 'Pin session', onSelect: onPin, disabled: busyAction === 'pin' },
              { label: 'Copy session id', onSelect: onCopyId },
              { label: 'Delete session', onSelect: onDelete, danger: true },
            ]}
          />
        </div>
      </div>
      <h1 className="session-title">{session.title}</h1>
      <div className="session-header-foot">
        <p className="session-meta"><span>{when(stats, session)}</span></p>
        <label className="thinking-control" title="Show thinking (t)">
          <input type="checkbox" checked={showThinking} onChange={(event) => onShowThinking(event.target.checked)} />
          Show thinking
        </label>
      </div>
    </header>
  );
}
