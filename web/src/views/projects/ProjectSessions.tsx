import { useCallback, useEffect, useState } from 'react';
import { Button } from '../../components/ui';
import { memoarApi } from '../../lib/api';
import type { SessionQuery, TimelinePage } from '../../lib/api/client-sessions';
import { projectOf } from '../../lib/projects';
import type { Machine, SessionSummary } from '../../lib/types';
import { SessionRow } from '../timeline/SessionRow';

export type LoadProjectSessions = (query: SessionQuery, cursor: string | null) => Promise<TimelinePage>;

const defaultLoad: LoadProjectSessions = (query, cursor) => memoarApi.listSessions(query, cursor, 30);

interface Loaded { sessions: SessionSummary[]; nextCursor: string | null; error: string | null }

/**
 * The project's sessions, newest first, from every folder it is made of. The
 * archive matches folders loosely, so sessions from another project whose path
 * merely contains one of these are left out here.
 */
export function ProjectSessions({ projectKey, paths, machines, onOpen, load = defaultLoad }: {
  projectKey: string;
  paths: string[];
  machines: Machine[];
  onOpen: (session: SessionSummary) => void;
  load?: LoadProjectSessions;
}) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [busy, setBusy] = useState(false);
  const query: SessionQuery = { workspace: paths.length === 1 ? paths[0]! : paths };
  const queryKey = JSON.stringify(query);
  const mine = useCallback((page: TimelinePage) => page.groups.flatMap((group) => group.sessions)
    .filter((session) => projectOf(session.workspace).key === projectKey), [projectKey]);

  useEffect(() => {
    let live = true;
    const parsed = JSON.parse(queryKey) as SessionQuery;
    load(parsed, null).then(
      (page) => { if (live) setLoaded({ sessions: mine(page), nextCursor: page.nextCursor, error: null }); },
      (error: unknown) => { if (live) setLoaded({ sessions: [], nextCursor: null, error: error instanceof Error ? error.message : 'Sessions could not be loaded' }); },
    );
    return () => { live = false; };
  }, [queryKey, load, mine]);

  const more = async () => {
    if (!loaded?.nextCursor) return;
    setBusy(true);
    try {
      const page = await load(JSON.parse(queryKey) as SessionQuery, loaded.nextCursor);
      setLoaded((current) => current && { ...current, sessions: [...current.sessions, ...mine(page)], nextCursor: page.nextCursor });
    } catch (error) {
      setLoaded((current) => current && { ...current, error: error instanceof Error ? error.message : 'More sessions could not be loaded' });
    } finally {
      setBusy(false);
    }
  };

  const machineNames = new Map(machines.map((machine) => [machine.id, machine.name]));
  if (loaded === null) return <p className="loading-line" role="status">Loading sessions</p>;
  return (
    <div className="project-sessions">
      {loaded.error ? <p role="alert" className="error-note">{loaded.error}</p> : null}
      {loaded.sessions.length === 0 && !loaded.error ? <p className="empty-note">No sessions in this project yet.</p> : null}
      {loaded.sessions.map((session) => (
        <SessionRow key={session.id} session={session} selected={false} onOpen={onOpen}
          machineName={session.machineId ? machineNames.get(session.machineId) : undefined} />
      ))}
      {loaded.nextCursor ? (
        <div className="section-foot"><Button size="sm" variant="ghost" disabled={busy} onClick={() => void more()}>{busy ? 'Loading sessions' : 'Load older sessions'}</Button></div>
      ) : null}
    </div>
  );
}
