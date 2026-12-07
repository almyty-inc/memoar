import { Button, formatRelative } from '../../components/ui';
import type { Transfer } from '../../lib/types';

/** What a copy's state means, from the side of the person reading it. */
export function copyStatus(transfer: Transfer): string {
  const incoming = transfer.direction === 'incoming';
  if (transfer.status === 'pending') return incoming ? 'Waiting for you' : 'Waiting for them';
  if (transfer.status === 'accepted') return incoming ? 'In your archive' : 'In their archive';
  if (transfer.status === 'declined') return 'Declined';
  return 'Expired';
}

/**
 * Copies of sessions sent between memoar accounts. An incoming one is offered
 * with the two things that can be done with it.
 *
 * The recipient cannot read the sender's archive, so an incoming copy's title
 * is not known until it is accepted. It reads "A session" until then.
 */
export function CopiesTab({ transfers, busy, onAccept, onDecline }: {
  transfers: Transfer[];
  busy: string | null;
  onAccept: (id: string) => void;
  onDecline: (id: string) => void;
}) {
  return (
    <section role="tabpanel" aria-label="Copies">
      <h2 className="sr-only">Copies</h2>
      <div className="list-toolbar tab-toolbar">
        <span className="meta">A copy is a masked session sent to another memoar account. They accept it into their own archive or decline it.</span>
      </div>
      <div className="row-list tab-list">
        {transfers.length === 0 ? <p className="empty-note">No copies sent or received yet.</p> : null}
        {transfers.map((transfer) => {
          const incoming = transfer.direction === 'incoming';
          const title = transfer.sessionTitle === transfer.sessionId ? 'A session' : transfer.sessionTitle;
          return (
            <div className="row transfer-row" key={transfer.id}>
              <span className="row-meta direction">{incoming ? 'From' : 'To'}</span>
              <span className="row-meta transfer-who">{incoming ? transfer.senderEmail : transfer.recipientEmail}</span>
              <span className="row-main">{title}</span>
              <span className="row-meta">{formatRelative(transfer.createdAt)}</span>
              {transfer.status === 'pending' && incoming ? (
                <span className="row-actions">
                  <Button size="sm" variant="primary" disabled={busy === transfer.id} onClick={() => onAccept(transfer.id)}>Add to my archive</Button>
                  <Button size="sm" variant="ghost" disabled={busy === transfer.id} onClick={() => onDecline(transfer.id)}>Decline</Button>
                </span>
              ) : <span className="row-meta status-cell">{copyStatus(transfer)}</span>}
            </div>
          );
        })}
      </div>
    </section>
  );
}
