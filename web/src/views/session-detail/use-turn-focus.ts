import { useEffect, useRef } from 'react';
import { turnAnchor } from '../../lib/notes';
import type { TurnSpan } from '../../lib/turn-span';
import { reveal } from './reveal';
import type { TurnView } from './transcript-model';

/**
 * Brings the cited turns into view once they are on the page.
 *
 * A long session arrives a page at a time, so a span further down fetches the
 * next page until its first turn is loaded, then scrolls there and moves focus
 * to it. A turn with nothing to draw is skipped by the transcript, so the first
 * drawn turn at or after the start stands in for it. Each request is revealed
 * once, so reading on and loading more does not pull the reader back. Asking
 * again, even for the same turns, is a new span object and reveals again.
 */
export function useTurnFocus(
  focus: TurnSpan | undefined,
  views: readonly TurnView[],
  canLoadMore: boolean,
  onLoadMore: (() => Promise<void>) | undefined,
): void {
  const revealed = useRef<TurnSpan | null>(null);
  const loading = useRef(false);
  useEffect(() => {
    if (!focus || revealed.current === focus) return;
    const target = views.find((view) => view.turn.ordinal >= focus.start);
    if (target) {
      if (reveal(turnAnchor(target.turn.id))) revealed.current = focus;
      return;
    }
    if (!canLoadMore || !onLoadMore || loading.current) return;
    loading.current = true;
    onLoadMore().catch(() => undefined).finally(() => { loading.current = false; });
  }, [focus, views, canLoadMore, onLoadMore]);
}
