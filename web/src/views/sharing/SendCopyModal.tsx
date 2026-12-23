import { useState } from 'react';
import { Button, Modal, plural } from '../../components/ui';
import type { SessionSummary } from '../../lib/types';
import { useFindings } from '../session-detail/share-findings';

/**
 * Sends one session to another memoar account.
 *
 * This was "Request transfer", which read as asking somebody for something.
 * It is the opposite: you offer a masked copy of your session, they accept it
 * into their own archive or decline it, and your session is not touched.
 */
export function SendCopyModal({ open, sessions, busy, onClose, onSubmit }: {
  open: boolean;
  sessions: SessionSummary[];
  busy: boolean;
  onClose: () => void;
  onSubmit: (input: { sessionId: string; recipientEmail: string }) => void;
}) {
  const [sessionId, setSessionId] = useState('');
  const [recipientEmail, setRecipientEmail] = useState('');
  const chosen = sessionId || sessions[0]?.id || '';
  const { findings } = useFindings(chosen, open);

  return (
    <Modal open={open} title="Send a copy to another memoar account" description="They get their own copy of the session, with secrets masked. Nothing is copied until they accept it." onClose={onClose}>
      <div className="modal-body">
        <label className="field-label">Session
          <select value={chosen} onChange={(event) => setSessionId(event.target.value)}>
            {sessions.map((session) => <option key={session.id} value={session.id}>{session.title}</option>)}
          </select>
        </label>
        <p className="meta">
          {findings === null ? 'Loading findings' : findings.length ? `${plural(findings.length, 'finding')} will be masked in their copy.` : 'No findings recorded. Check for private details before sharing.'}
        </p>
        <label className="field-label">Their memoar email
          <input type="email" value={recipientEmail} placeholder="teammate@example.com" onChange={(event) => setRecipientEmail(event.target.value)} />
        </label>
      </div>
      <footer className="modal-actions">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !chosen || !recipientEmail.includes('@')} onClick={() => onSubmit({ sessionId: chosen, recipientEmail })}>
          {busy ? 'Sending' : 'Send copy'}
        </Button>
      </footer>
    </Modal>
  );
}
