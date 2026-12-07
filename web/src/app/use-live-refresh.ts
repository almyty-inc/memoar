import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import { memoarApi } from '../lib/api';
import type { DashboardState } from '../lib/types';
import { mergeTimelinePage } from './bootstrap';

export interface LiveRefresh {
  /** Call when an older timeline page is loaded, so a refresh keeps it. */
  notePageLoaded: () => void;
  /** Reads the dashboard again without a spinner. A failure rejects and changes nothing. */
  refreshQuietly: () => Promise<void>;
}

/**
 * The archive changes while the page is open: a machine uploads, the worker
 * files what it uploaded. The list used to stay as it was until a reload.
 * Every 20 seconds while the tab is visible, and when it comes back into
 * view, the dashboard is read again without a spinner. New sessions are
 * merged in front of the pages already scrolled through, and a failure is
 * left for the next try rather than put on screen.
 *
 * Get started asks more often, through `refreshQuietly`, while it waits for
 * the first machine and the first session.
 */
export function useLiveRefresh(setDashboard: Dispatch<SetStateAction<DashboardState>>, setLoadedAt: (at: number) => void, restartOn: unknown): LiveRefresh {
  const extraPages = useRef(0);

  const refreshQuietly = useCallback(async () => {
    const fresh = await memoarApi.loadDashboard();
    setDashboard((current) => extraPages.current === 0 ? fresh : {
      ...fresh,
      timeline: mergeTimelinePage(fresh.timeline, current.timeline),
      nextTimelineCursor: current.nextTimelineCursor ?? null,
    });
    setLoadedAt(Date.now());
  }, [setDashboard, setLoadedAt]);

  useEffect(() => {
    if (!memoarApi.configured || !memoarApi.authenticated) return;
    let busy = false;
    const refresh = () => {
      if (busy || document.visibilityState !== 'visible') return;
      busy = true;
      void refreshQuietly().catch(() => undefined).finally(() => { busy = false; });
    };
    const timer = window.setInterval(refresh, 20_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [restartOn, refreshQuietly]);

  const notePageLoaded = useCallback(() => { extraPages.current += 1; }, []);
  return { notePageLoaded, refreshQuietly };
}
