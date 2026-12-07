import type { SessionSummary } from './types';

/** Whether a session has anything around it worth fetching: a parent, other parts, subagents. */
export function hasRelations(session: SessionSummary): boolean {
  return Boolean(session.parentSessionId || session.continuesSessionId || session.continuedBySessionId || session.subagentCount);
}

/** "compacted 3 times", for a row and for the detail. */
export function compactionLabel(count: number): string {
  return count === 1 ? 'compacted once' : `compacted ${count} times`;
}
