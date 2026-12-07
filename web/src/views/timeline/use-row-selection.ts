import { useCallback, useMemo, useRef, useState } from 'react';

export interface RowSelection {
  selected: ReadonlySet<string>;
  has: (id: string) => boolean;
  /** Flips one row. With `range`, every row between the last flipped one and this one takes this row's new state. */
  toggle: (id: string, range?: boolean) => void;
  clear: () => void;
}

/**
 * Which rows of a list are ticked, for acting on several sessions at once.
 *
 * `order` is the list as it is drawn, so a shift-click selects what the reader
 * sees between the two rows. Ids that leave the list stay selected: a filter
 * change does not throw away a selection built up across filters.
 */
export function useRowSelection(order: readonly string[]): RowSelection {
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const anchor = useRef<string | null>(null);

  const toggle = useCallback((id: string, range = false) => {
    // Read now: the updater below runs later, after the anchor has moved.
    const from = anchor.current === null ? -1 : order.indexOf(anchor.current);
    const to = order.indexOf(id);
    setSelected((current) => {
      const next = new Set(current);
      const on = !current.has(id);
      const ids = range && from >= 0 && to >= 0
        ? order.slice(Math.min(from, to), Math.max(from, to) + 1)
        : [id];
      for (const each of ids) {
        if (on) next.add(each);
        else next.delete(each);
      }
      return next;
    });
    anchor.current = id;
  }, [order]);

  const clear = useCallback(() => {
    anchor.current = null;
    setSelected(new Set());
  }, []);

  return useMemo(() => ({ selected, has: (id: string) => selected.has(id), toggle, clear }), [selected, toggle, clear]);
}
