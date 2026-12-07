import { useCallback, useRef, useState } from 'react';
import { memoarApi } from '../lib/api';
import type { SessionDetailData } from '../lib/types';

/** Transcripts kept in memory. The oldest goes first past this. */
export const CACHE_LIMIT = 40;
/** Prefetches waiting their turn. Older wishes are dropped for newer ones. */
export const PREFETCH_QUEUE = 2;

/**
 * Loaded transcripts, kept for the life of the tab.
 *
 * Moving through the list with j and k shows the next transcript at once
 * because it was fetched while the previous one was being read: the list
 * prefetches the neighbours of the selected row and whatever the pointer rests
 * on. A request already in flight is shared rather than repeated.
 *
 * Prefetching is quiet and one at a time. It used to fire a full first page
 * for every row the pointer crossed, all in parallel, and each arrival
 * re-rendered the open transcript. Now a prefetch fills the cache without
 * telling React, waits behind the one before it, and only the newest two
 * wishes are kept. Opening a session clears the queue.
 *
 * Only the first page of turns is fetched up front. `loadMore` adds the next
 * page as the reader scrolls, so a 30,000-turn session opens as fast as a
 * short one.
 */
export function useSessionCache() {
  const cache = useRef(new Map<string, SessionDetailData>());
  const inflight = useRef(new Map<string, Promise<SessionDetailData>>());
  const more = useRef(new Map<string, Promise<void>>());
  const queue = useRef<string[]>([]);
  const prefetching = useRef(false);
  const opened = useRef<string | null>(null);
  const [version, setVersion] = useState(0);

  const keep = useCallback((id: string, detail: SessionDetailData) => {
    cache.current.delete(id);
    cache.current.set(id, detail);
    // The open session is never the one let go, however long it has been read.
    const evictable = [...cache.current.keys()].filter((key) => key !== opened.current);
    while (cache.current.size > CACHE_LIMIT && evictable.length > 0) cache.current.delete(evictable.shift()!);
  }, []);

  /** The first page, shared between whoever asks. Does not re-render. */
  const fetchFirst = useCallback((id: string): Promise<SessionDetailData> => {
    const cached = cache.current.get(id);
    if (cached) return Promise.resolve(cached);
    const pending = inflight.current.get(id);
    if (pending) return pending;
    const request = memoarApi.getSession({ id }).then((loaded) => {
      keep(id, loaded);
      return loaded;
    }).finally(() => { inflight.current.delete(id); });
    inflight.current.set(id, request);
    return request;
  }, [keep]);

  /** The session a reader opened. Its arrival re-renders. */
  const load = useCallback((id: string): Promise<SessionDetailData> => {
    queue.current = [];
    opened.current = id;
    return fetchFirst(id).then((loaded) => {
      setVersion((count) => count + 1);
      return loaded;
    });
  }, [fetchFirst]);

  /** The next page of an open session. One request at a time per session. */
  const loadMore = useCallback((id: string): Promise<void> => {
    const current = cache.current.get(id);
    if (!current?.nextCursor) return Promise.resolve();
    const pending = more.current.get(id);
    if (pending) return pending;
    const request = memoarApi.getMoreTurns(current)
      .then((next) => { keep(id, next); setVersion((count) => count + 1); })
      .finally(() => { more.current.delete(id); });
    more.current.set(id, request);
    return request;
  }, [keep]);

  /** Works through the queue, one request at a time, until it is empty. */
  const pump = useCallback(async () => {
    if (prefetching.current) return;
    prefetching.current = true;
    try {
      for (let id = queue.current.shift(); id !== undefined; id = queue.current.shift()) {
        await fetchFirst(id).catch(() => undefined);
      }
    } finally {
      prefetching.current = false;
    }
  }, [fetchFirst]);

  /** Fetch ahead of need. A failure here is retried when the row is opened. */
  const prefetch = useCallback((id: string | undefined) => {
    if (!id || !memoarApi.authenticated || cache.current.has(id) || inflight.current.has(id)) return;
    queue.current = [id, ...queue.current.filter((queued) => queued !== id)].slice(0, PREFETCH_QUEUE);
    void pump();
  }, [pump]);

  const peek = useCallback((id: string | undefined) => (id ? cache.current.get(id) : undefined), []);
  const drop = useCallback((id: string) => { cache.current.delete(id); setVersion((count) => count + 1); }, []);

  return { load, loadMore, prefetch, peek, drop, version };
}
