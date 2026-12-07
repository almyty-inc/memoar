import { useState } from 'react';
import { Button } from '../../components/ui';
import { memoarApi } from '../../lib/api';

/** The addresses typed into one field, split on commas, spaces and new lines. */
export function parseEmails(value: string): string[] {
  return [...new Set(value.split(/[\s,;]+/u).map((part) => part.trim()).filter(Boolean))];
}

const looksLikeEmail = (value: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/u.test(value);

/**
 * "Only people I invite": a copy sent to other memoar accounts by email.
 *
 * This is the transfer the server has always had, under a name that says what
 * it does. The recipient sees it under Shared, Copies, and accepts it into
 * their own archive or declines it. Nothing is copied until they accept.
 */
export function ShareInviteStep({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const [value, setValue] = useState('');
  const [sentTo, setSentTo] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const emails = parseEmails(value);
  const invalid = emails.filter((email) => !looksLikeEmail(email));

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const review = await memoarApi.completeRedactionReview(sessionId);
      for (const recipientEmail of emails) {
        await memoarApi.requestTransfer({ sessionId, recipientEmail, redactionReviewId: review.id });
      }
      setSentTo(emails);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The copy could not be sent');
    } finally {
      setBusy(false);
    }
  };

  if (sentTo) {
    return (
      <>
        <div className="modal-body">
          <p><strong>Sent to {sentTo.join(', ')}.</strong></p>
          <p className="muted">They see it under Shared, Copies, the next time they sign in, and can add it to their archive or decline it. You can follow it there too.</p>
        </div>
        <footer className="modal-actions"><Button variant="primary" onClick={onClose}>Done</Button></footer>
      </>
    );
  }

  return (
    <>
      <div className="modal-body">
        <p className="muted">
          Each person gets their own copy of this session in their memoar archive, masked the same way.
          Nothing is copied until they accept it. Your session stays as it is.
        </p>
        <label className="field-label">Their memoar email
          <input type="email" multiple value={value} placeholder="teammate@example.com" onChange={(event) => setValue(event.target.value)} />
        </label>
        {invalid.length ? <p className="meta">Not an email address: {invalid.join(', ')}</p> : null}
        {error ? <p role="alert" className="error-note">{error}</p> : null}
      </div>
      <footer className="modal-actions">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || emails.length === 0 || invalid.length > 0} onClick={() => void send()}>
          {busy ? 'Sending' : emails.length > 1 ? `Send ${emails.length} copies` : 'Send copy'}
        </Button>
      </footer>
    </>
  );
}
