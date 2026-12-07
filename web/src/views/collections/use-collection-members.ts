import { useCallback, useEffect, useState } from 'react';
import { memoarApi } from '../../lib/api';
import type { Collection, SessionSummary } from '../../lib/types';

export interface CollectionMembers {
  /** Null while the first read is in flight. */
  sessions: SessionSummary[] | null;
  error: string | null;
  add: (sessionIds: string[]) => Promise<Collection>;
  /** False when the archive refused, with the reason in `error`. */
  remove: (sessionId: string) => Promise<boolean>;
}

function message(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/**
 * The sessions in one collection, read from the archive and kept in step with
 * what this page adds and removes.
 */
export function useCollectionMembers(collectionId: string): CollectionMembers {
  const [loaded, setLoaded] = useState<{ id: string; sessions: SessionSummary[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const read = useCallback(async () => {
    const sessions = await memoarApi.listCollectionSessions(collectionId);
    setLoaded({ id: collectionId, sessions });
  }, [collectionId]);

  useEffect(() => {
    let live = true;
    memoarApi.listCollectionSessions(collectionId).then(
      (sessions) => { if (live) { setLoaded({ id: collectionId, sessions }); setError(null); } },
      (failure: unknown) => { if (live) setError(message(failure, 'The collection could not be read')); },
    );
    return () => { live = false; };
  }, [collectionId]);

  const add = useCallback(async (sessionIds: string[]) => {
    const updated = await memoarApi.addSessionsToCollection(collectionId, sessionIds);
    await read();
    return updated;
  }, [collectionId, read]);

  const remove = useCallback(async (sessionId: string) => {
    setError(null);
    try {
      await memoarApi.removeSessionFromCollection(collectionId, sessionId);
      setLoaded((current) => current && { ...current, sessions: current.sessions.filter((session) => session.id !== sessionId) });
      return true;
    } catch (failure) {
      setError(message(failure, 'The session could not be removed'));
      return false;
    }
  }, [collectionId]);

  return { sessions: loaded?.id === collectionId ? loaded.sessions : null, error, add, remove };
}
