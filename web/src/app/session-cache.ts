import { useCallback, useRef, useState } from 'react';
import { memoarApi } from '../lib/api';
import type { SessionDetailData } from '../lib/types';

/**
 * Loaded transcripts, kept for the life of the tab.
 *
 * Moving through the list with j and k shows the next transcript at once
 * because it was fetched while the previous one was being read: the list
 * prefetches the neighbours of the selected row and whatever the pointer rests
 * on. A request already in flight is shared rather than repeated.
 *
 * Only the first page of turns is fetched up front. `loadMore` adds the next
 * page as the reader scrolls, so a 30,000-turn session opens as fast as a
 * short one.
 */
export function useSessionCache() {
  const cache = useRef(new Map<string, SessionDetailData>());
  const inflight = useRef(new Map<string, Promise<SessionDetailData>>());
  const more = useRef(new Map<string, Promise<void>>());
  const [version, setVersion] = useState(0);

  const store = useCallback((id: string, detail: SessionDetailData) => {
    cache.current.set(id, detail);
    setVersion((count) => count + 1);
  }, []);

  const load = useCallback((id: string): Promise<SessionDetailData> => {
    const cached = cache.current.get(id);
    if (cached) return Promise.resolve(cached);
    const pending = inflight.current.get(id);
    if (pending) return pending;
    const request = memoarApi.getSession({ id }).then((loaded) => {
      store(id, loaded);
      return loaded;
    }).finally(() => { inflight.current.delete(id); });
    inflight.current.set(id, request);
    return request;
  }, [store]);

  /** The next page of an open session. One request at a time per session. */
  const loadMore = useCallback((id: string): Promise<void> => {
    const current = cache.current.get(id);
    if (!current?.nextCursor) return Promise.resolve();
    const pending = more.current.get(id);
    if (pending) return pending;
    const request = memoarApi.getMoreTurns(current)
      .then((next) => store(id, next))
      .finally(() => { more.current.delete(id); });
    more.current.set(id, request);
    return request;
  }, [store]);

  /** Fetch ahead of need. A failure here is retried when the row is opened. */
  const prefetch = useCallback((id: string | undefined) => {
    if (!id || !memoarApi.authenticated || cache.current.has(id)) return;
    load(id).catch(() => undefined);
  }, [load]);

  const peek = useCallback((id: string | undefined) => (id ? cache.current.get(id) : undefined), []);
  const drop = useCallback((id: string) => { cache.current.delete(id); setVersion((count) => count + 1); }, []);

  return { load, loadMore, prefetch, peek, drop, version };
}
