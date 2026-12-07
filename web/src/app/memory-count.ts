import { useEffect, useState } from 'react';
import { memoarApi } from '../lib/api';

/**
 * Memory files plus saved facts, for the count beside Memory in the sidebar.
 *
 * Asked again whenever the reader leaves or enters the memory page, which is
 * where the number changes. A failure leaves the count out rather than
 * showing a wrong one.
 */
export function useMemoryCount(active: boolean, onMemoryPage: boolean): number | undefined {
  const [count, setCount] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (!active) return undefined;
    let cancelled = false;
    void Promise.all([memoarApi.listMemory(), memoarApi.listMemoryFacts().catch(() => ({ items: [] }))])
      .then(([files, facts]) => { if (!cancelled) setCount(files.items.length + facts.items.length); })
      .catch(() => { if (!cancelled) setCount(undefined); });
    return () => { cancelled = true; };
  }, [active, onMemoryPage]);
  return count;
}
