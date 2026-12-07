import { useEffect, useRef } from 'react';
import { pathForRoute, type Route } from '../lib/routes';
import type { ViewId } from '../lib/types';

const GET_STARTED: Route = { view: 'onboarding' };

/**
 * An empty archive opens on Get started rather than an empty session list.
 *
 * It decides once, on the first screen after the archive loads, so somebody
 * who then opens Sessions on purpose stays there. Sign-in and device approval
 * do not count as that first screen: the decision waits for what follows them.
 * The address is replaced, not pushed, so Back does not return to the empty list.
 */
export function useFirstRunLanding({ ready, view, empty, setRoute }: {
  /** The archive has loaded without an error. */
  ready: boolean;
  view: ViewId;
  /** No session in the archive and none listed. */
  empty: boolean;
  setRoute: (route: Route) => void;
}) {
  const decided = useRef(false);
  useEffect(() => {
    if (decided.current || !ready || view === 'signin' || view === 'device') return;
    decided.current = true;
    if (view !== 'timeline' || !empty) return;
    setRoute(GET_STARTED);
    window.history.replaceState(null, '', pathForRoute(GET_STARTED));
  }, [ready, view, empty, setRoute]);
}
