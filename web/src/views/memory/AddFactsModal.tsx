import { useEffect, useState } from 'react';
import { Modal } from '../../components/ui';
import { memoarApi } from '../../lib/api';
import { projectName } from '../../lib/projects';
import type { MemoryFact, SessionSummary } from '../../lib/types';
import { FactReview } from './FactReview';

/**
 * Adding facts from the memory page. A fact is cited to a session, so the
 * session comes first: pick the project, then one of its sessions, then
 * suggest facts from it or write them by hand.
 */
export function AddFactsModal({ open, loading, workspaces, initialWorkspace, onClose, onSaved }: {
  open: boolean;
  loading: boolean;
  workspaces: string[];
  initialWorkspace: string | null;
  onClose: () => void;
  onSaved: (facts: MemoryFact[]) => void;
}) {
  // The dialog can open before the archive returns its list of projects.
  const [requested, setWorkspace] = useState(initialWorkspace);
  const workspace = requested && workspaces.includes(requested) ? requested : workspaces[0] ?? '';
  // Sessions are held with the project they were loaded for, so switching
  // project shows "Loading" until that project's list arrives.
  const [loaded, setLoaded] = useState<{ workspace: string; sessions: SessionSummary[] } | null>(null);
  const [chosen, setChosen] = useState('');
  const [error, setError] = useState<string | null>(null);
  const sessions = loaded?.workspace === workspace ? loaded.sessions : null;
  const sessionId = sessions?.some((session) => session.id === chosen) ? chosen : sessions?.[0]?.id ?? '';

  useEffect(() => {
    if (!open || !workspace) return undefined;
    let cancelled = false;
    void memoarApi.listSessions({ workspace }, null, 50)
      .then((page) => { if (!cancelled) setLoaded({ workspace, sessions: page.groups.flatMap((group) => group.sessions) }); })
      .catch((cause: unknown) => { if (!cancelled) setError(cause instanceof Error ? cause.message : 'Sessions could not be loaded'); });
    return () => { cancelled = true; };
  }, [open, workspace]);

  return (
    <Modal open={open} title="Add facts to memory" description="Facts are short things every connected agent should know about a project. Each one cites the session it came from." onClose={onClose}>
      <div className="modal-body fact-source">
        {loading ? <p role="status">Loading projects</p> : workspaces.length === 0 ? <p className="meta">Facts come from sessions, and there are none yet. Connect a machine first.</p> : (
          <>
            <label>
              Project
              <select value={workspace} onChange={(event) => { setError(null); setWorkspace(event.target.value); }}>
                {workspaces.map((path) => <option key={path} value={path} title={path}>{projectName(path)}</option>)}
              </select>
            </label>
            <label>
              From session
              <select value={sessionId} disabled={!sessions || sessions.length === 0} onChange={(event) => setChosen(event.target.value)}>
                {sessions === null ? <option value="">{error ? 'Sessions unavailable' : 'Loading sessions'}</option> : null}
                {sessions?.length === 0 ? <option value="">No sessions in this project</option> : null}
                {sessions?.map((session) => <option key={session.id} value={session.id}>{session.title}</option>)}
              </select>
            </label>
          </>
        )}
        {error ? <p role="alert" className="error-note">{error}</p> : null}
      </div>
      {sessionId ? <FactReview key={sessionId} sessionId={sessionId} onCancel={onClose} onSaved={onSaved} /> : null}
    </Modal>
  );
}
