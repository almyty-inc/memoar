import { useEffect, useRef, useState } from 'react';
import { Button, Modal, plural } from '../../components/ui';
import { findingLabel, groupFindings, useFindings } from './share-findings';
import { ShareInviteStep } from './ShareInviteStep';
import { SharePublicStep } from './SharePublicStep';

export { groupFindings } from './share-findings';

type Audience = 'public' | 'invite';

/**
 * Sharing a session, in two steps.
 *
 * First the check: what the secret scan found, each kind once with a count,
 * all of it masked for anyone the session is shared with. A session where the
 * scan found nothing skips straight past it. Then who it is for: anyone with a
 * link, as a public page, or named memoar accounts, as a copy each.
 *
 * The private viewer and importer links this dialog used to make are no
 * longer offered here. Their server endpoints are unchanged, and links made
 * before still open at /s/<token>.
 */
export function ShareReviewModal({ open, approved, error, sessionId, onApprove, onClose }: {
  open: boolean;
  approved: boolean;
  /** Why the last attempt did not work, said inside the dialog that covers the page. */
  error: string | null;
  sessionId: string;
  onApprove: () => void;
  onClose: () => void;
}) {
  // Kept past approval, so the second step can say when nothing was found.
  const { findings, error: findingsError } = useFindings(sessionId, open && !approved);
  const clean = findings !== null && findings.length === 0;
  const [audience, setAudience] = useState<Audience>('public');
  const autoApproved = useRef(false);

  // Nothing to check means nothing to approve. The review is still recorded,
  // because a link can only be made against one.
  useEffect(() => {
    if (!open) { autoApproved.current = false; return; }
    if (approved || findings === null || findings.length > 0 || autoApproved.current) return;
    autoApproved.current = true;
    onApprove();
  }, [open, approved, findings, onApprove]);

  // An approval that failed leaves the error on screen and the button to try again.
  const checking = !approved && (findings === null || findings.length === 0) && !findingsError && !error;

  return (
    <Modal
      open={open}
      title={approved ? 'Share this session' : checking ? 'Loading findings' : 'Check before sharing'}
      {...(approved || checking ? {} : { description: 'Review these matches and check your masking rules before sharing.' })}
      onClose={onClose}
    >
      {!approved ? (
        <>
          <div className="modal-body">
            {checking ? <p className="meta" aria-live="polite">Loading saved findings</p> : null}
            {findings && findings.length > 0 ? (
              <>
                <p><strong>{plural(findings.length, 'finding')} in this session</strong></p>
                <div className="row-list">
                  {groupFindings(findings).map((group) => (
                    <div className="row" key={group.kind}>
                      <span className="row-main">{findingLabel(group.kind)} <span className="meta">{plural(group.count, 'finding')}</span></span>
                      {group.previews.map((preview) => <code key={preview} className="meta">{preview}</code>)}
                      <span className="row-meta">Masked</span>
                    </div>
                  ))}
                </div>
              </>
            ) : null}
            {findingsError ? <p role="alert" className="error-note">{findingsError}</p> : null}
            {error ? <p role="alert" className="error-note">{error}</p> : null}
          </div>
          <footer className="modal-actions">
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            {checking || findings === null ? null : <Button variant="primary" onClick={onApprove}>{findings.length ? 'Mask these and continue' : 'Continue'}</Button>}
          </footer>
        </>
      ) : (
        <>
          <div className="modal-body">
            {clean ? <p className="meta">No findings recorded. Check for private details before sharing.</p> : null}
            {error ? <p role="alert" className="error-note">{error}</p> : null}
            <div className="choice-list" role="radiogroup" aria-label="Who can see it">
              <label className="choice">
                <input type="radio" name="audience" checked={audience === 'public'} onChange={() => setAudience('public')} />
                <strong>Anyone with the link</strong><small>A public page. No memoar account needed.</small>
              </label>
              <label className="choice">
                <input type="radio" name="audience" checked={audience === 'invite'} onChange={() => setAudience('invite')} />
                <strong>Only people I invite</strong><small>A copy in their memoar archive.</small>
              </label>
            </div>
          </div>
          {audience === 'public'
            ? <SharePublicStep key="public" sessionId={sessionId} onClose={onClose} />
            : <ShareInviteStep key="invite" sessionId={sessionId} onClose={onClose} />}
        </>
      )}
    </Modal>
  );
}
