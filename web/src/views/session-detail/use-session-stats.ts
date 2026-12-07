import { useEffect, useMemo, useState } from 'react';
import { memoarApi } from '../../lib/api';
import { statsFromTurns } from '../../lib/session-stats';
import type { SessionDetailData, SessionStats } from '../../lib/types';

export type LoadStats = (sessionId: string) => Promise<SessionStats | null>;

const defaultLoad: LoadStats = (sessionId) => (memoarApi.authenticated ? memoarApi.getSessionStats(sessionId) : Promise.resolve(null));

/**
 * The header's figures. The archive's whole-session answer when it gives one,
 * otherwise a count over the turns loaded so far, marked as partial while
 * more turns wait behind the cursor.
 */
export function useSessionStats(detail: SessionDetailData, load: LoadStats = defaultLoad): SessionStats {
  const sessionId = detail.session.id;
  const [server, setServer] = useState<{ id: string; stats: SessionStats } | null>(null);
  useEffect(() => {
    let active = true;
    load(sessionId)
      .then((stats) => { if (active && stats) setServer({ id: sessionId, stats }); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [sessionId, load]);

  const local = useMemo(
    () => statsFromTurns(detail.turns, !detail.nextCursor, detail.tokenTotals),
    [detail.turns, detail.nextCursor, detail.tokenTotals],
  );
  if (server?.id === sessionId) return server.stats;
  return local;
}
