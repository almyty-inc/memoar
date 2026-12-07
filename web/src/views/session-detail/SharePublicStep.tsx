import { useEffect, useState } from 'react';
import { Button, CopyButton, plural } from '../../components/ui';
import { memoarApi } from '../../lib/api';
import { publicPageUrl, type PublicSessionView, type PublicShare } from '../../lib/public-share';
import { PublicFacts } from '../public/PublicSessionPage';
import { PublicTranscript } from '../public/PublicTranscript';

/** Turns the chosen expiry option into the timestamp the contract expects. */
export function expiresAt(option: string): string | null {
  if (option === 'never') return null;
  return new Date(Date.now() + Number(option) * 24 * 60 * 60 * 1000).toISOString();
}

const toggled = (set: ReadonlySet<string>, id: string) => {
  const next = new Set(set);
  if (next.has(id)) next.delete(id); else next.add(id);
  return next;
};

/**
 * "Anyone with the link": a public page, shown first exactly as a visitor
 * will see it. The preview comes from the server, masked the way the page
 * will be. Turns and tool outputs can be left out one by one.
 */
export function SharePublicStep({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const [hideThinking, setHideThinking] = useState(true);
  const [hideToolOutputs, setHideToolOutputs] = useState(false);
  const [allowIndexing, setAllowIndexing] = useState(false);
  const [expiry, setExpiry] = useState('never');
  const [hiddenTurns, setHiddenTurns] = useState<ReadonlySet<string>>(new Set());
  const [hiddenBlocks, setHiddenBlocks] = useState<ReadonlySet<string>>(new Set());
  const [preview, setPreview] = useState<PublicSessionView | null>(null);
  const [published, setPublished] = useState<PublicShare | null>(null);
  const [unpublished, setUnpublished] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    memoarApi.previewPublicShare(sessionId, { hideThinking, hideToolOutputs })
      .then((view) => { if (active) { setPreview(view); setError(null); } })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : 'The preview could not be made'); });
    return () => { active = false; };
  }, [sessionId, hideThinking, hideToolOutputs]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await action(); } catch (cause) { setError(cause instanceof Error ? cause.message : 'That did not work'); } finally { setBusy(false); }
  };

  const publish = () => run(async () => {
    // The review is the record that the owner saw the findings before the
    // session left the archive. The check step before this one showed them.
    const review = await memoarApi.completeRedactionReview(sessionId);
    setPublished(await memoarApi.publishSession({
      sessionId, redactionReviewId: review.id, expiresAt: expiresAt(expiry),
      hideThinking, hideToolOutputs, allowIndexing, hiddenTurnIds: [...hiddenTurns], hiddenBlockIds: [...hiddenBlocks],
    }));
  });

  if (published) {
    const url = publicPageUrl(published.slug);
    return (
      <>
        <div className="modal-body">
          {unpublished ? <p><strong>Unpublished.</strong> <span className="muted">The link no longer works.</span></p> : (
            <>
              <p><strong>Published.</strong> <span className="muted">Anyone with this link can read the page. {plural(published.viewCount, 'view')} so far.</span></p>
              <div className="command"><code>{url}</code><CopyButton value={url} label="Copy link" /></div>
              <p className="meta">Turns added to the session later are not shown until you update the page under Shared.</p>
            </>
          )}
          {error ? <p role="alert" className="error-note">{error}</p> : null}
        </div>
        <footer className="modal-actions">
          {unpublished ? null : (
            <Button variant="ghost" disabled={busy} onClick={() => void run(async () => { await memoarApi.unpublishPublicShare(published.id); setUnpublished(true); })}>Unpublish</Button>
          )}
          <Button variant="primary" onClick={onClose}>Done</Button>
        </footer>
      </>
    );
  }

  return (
    <>
      <div className="modal-body">
        <div className="share-options">
          <label className="share-option"><input type="checkbox" checked={hideThinking} onChange={(event) => setHideThinking(event.target.checked)} /> Hide thinking</label>
          <label className="share-option"><input type="checkbox" checked={hideToolOutputs} onChange={(event) => setHideToolOutputs(event.target.checked)} /> Hide tool outputs</label>
          <label className="share-option"><input type="checkbox" checked={allowIndexing} onChange={(event) => setAllowIndexing(event.target.checked)} /> Allow search engines</label>
        </div>
        <label className="field-label">Link expires
          <select value={expiry} onChange={(event) => setExpiry(event.target.value)}>
            <option value="never">Never</option><option value="7">In 7 days</option><option value="30">In 30 days</option><option value="90">In 90 days</option>
          </select>
        </label>
        <p><strong>This is what anyone with the link will see</strong></p>
        {preview ? (
          <div className="share-preview">
            <PublicFacts view={preview} />
            <PublicTranscript
              turns={preview.turns}
              controls={{
                hiddenTurns, hiddenBlocks,
                onToggleTurn: (id) => setHiddenTurns((current) => toggled(current, id)),
                onToggleBlock: (id) => setHiddenBlocks((current) => toggled(current, id)),
              }}
            />
          </div>
        ) : error ? null : <p className="meta">Making the preview</p>}
        {error ? <p role="alert" className="error-note">{error}</p> : null}
      </div>
      <footer className="modal-actions">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || preview === null} onClick={() => void publish()}>{busy ? 'Publishing' : 'Publish page'}</Button>
      </footer>
    </>
  );
}
