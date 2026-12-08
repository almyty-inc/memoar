import { useEffect, useRef, useState } from 'react';
import type { Command, LiveSource } from './command-search';

/** How long typing has to pause before the archive is asked. */
const DEBOUNCE_MS = 140;

/**
 * What the live sources found for a query, kept current as the query changes.
 *
 * Nothing is asked for an empty query. Each source answers on its own, so a
 * slow one does not hold back the others, and a source that fails adds
 * nothing. An answer to an older query is dropped.
 */
export function useLiveResults(sources: readonly LiveSource[], query: string): { results: Command[]; pending: boolean } {
  const latest = useRef(sources);
  useEffect(() => { latest.current = sources; });
  const [state, setState] = useState<{ query: string; results: Command[]; waiting: number }>({ query: '', results: [], waiting: 0 });

  useEffect(() => {
    const phrase = query.trim();
    if (!phrase || latest.current.length === 0) {
      setState({ query: phrase, results: [], waiting: 0 });
      return undefined;
    }
    const controller = new AbortController();
    setState({ query: phrase, results: [], waiting: latest.current.length });
    const timer = window.setTimeout(() => {
      for (const source of latest.current) {
        void source(phrase, controller.signal)
          .catch(() => [] as Command[])
          .then((found) => {
            if (controller.signal.aborted) return;
            setState((current) => ({ query: phrase, results: [...current.results, ...found], waiting: Math.max(0, current.waiting - 1) }));
          });
      }
    }, DEBOUNCE_MS);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [query]);

  return { results: state.query === query.trim() ? state.results : [], pending: state.waiting > 0 };
}
