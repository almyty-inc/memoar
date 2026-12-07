import { formatRelative } from '../../components/ui';
import type { MemoryDocument } from '../../lib/types';

function exact(iso: string): string {
  return new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
}

/**
 * "Changed 3d ago", with the exact time on hover.
 *
 * The time the text last changed, not the last sync. An archive older than
 * contract 0.5.2 has only the sync time, and then the label says "Synced" so
 * it does not pass one off as the other.
 */
export function ChangedAt({ document, at }: { document?: MemoryDocument; at?: string }) {
  if (at) return <span title={exact(at)}>Changed {formatRelative(at)}</span>;
  if (!document) return null;
  if (!document.changedAt) return <span title={`Last synced ${exact(document.capturedAt)}`}>Synced {formatRelative(document.capturedAt)}</span>;
  return <span title={`Changed ${exact(document.changedAt)}. Last synced ${exact(document.capturedAt)}.`}>Changed {formatRelative(document.changedAt)}</span>;
}
