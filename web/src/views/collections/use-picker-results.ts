import { useCallback, useEffect, useMemo, useState } from 'react';
import { memoarApi } from '../../lib/api';
import type { SessionQuery } from '../../lib/api/client-sessions';
import type { SessionSummary } from '../../lib/types';

export interface PickerResults {
  sessions: SessionSummary[];
  loading: boolean;
  error: string | null;
  hasMore: boolean;
  loadMore: () => void;
}

interface Loaded {
  key: string;
  sessions: SessionSummary[];
  cursor: string | null;
  error: string | null;
}

/**
 * Sessions to choose from: the archive's own list, newest first, or, once
 * there is text, a search over transcripts. Both take the same project, agent
 * and time filters. The text waits a moment after the last keystroke.
 */
export function usePickerResults(text: string, filter: SessionQuery, delay = 250): PickerResults {
  const phrase = text.trim();
  const key = JSON.stringify([phrase, filter]);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  // The same filter object for as long as its contents stay the same.
  const stableFilter = useMemo(() => (JSON.parse(key) as [string, SessionQuery])[1], [key]);

  useEffect(() => {
    let live = true;
    const run = async (): Promise<Omit<Loaded, 'key'>> => {
      if (phrase) {
        const found = await memoarApi.search(phrase, stableFilter);
        return { sessions: found.items, cursor: null, error: null };
      }
      const page = await memoarApi.listSessions(stableFilter, null);
      return { sessions: page.groups.flatMap((group) => group.sessions), cursor: page.nextCursor, error: null };
    };
    const timer = window.setTimeout(() => {
      run().then(
        (result) => { if (live) setLoaded({ key, ...result }); },
        (failure: unknown) => { if (live) setLoaded({ key, sessions: [], cursor: null, error: failure instanceof Error ? failure.message : 'Sessions could not be loaded' }); },
      );
    }, phrase ? delay : 0);
    return () => { live = false; window.clearTimeout(timer); };
  }, [key, phrase, stableFilter, delay]);

  const current = loaded?.key === key ? loaded : null;

  const loadMore = useCallback(() => {
    if (!current?.cursor || loadingMore) return;
    setLoadingMore(true);
    memoarApi.listSessions(stableFilter, current.cursor).then(
      (page) => setLoaded((previous) => (previous?.key !== key ? previous : {
        ...previous,
        sessions: [...previous.sessions, ...page.groups.flatMap((group) => group.sessions)],
        cursor: page.nextCursor,
      })),
      (failure: unknown) => setLoaded((previous) => (previous?.key !== key ? previous : { ...previous, error: failure instanceof Error ? failure.message : 'More sessions could not be loaded' })),
    ).finally(() => setLoadingMore(false));
  }, [current, loadingMore, stableFilter, key]);

  return {
    sessions: current?.sessions ?? [],
    loading: current === null || loadingMore,
    error: current?.error ?? null,
    hasMore: Boolean(current?.cursor),
    loadMore,
  };
}
