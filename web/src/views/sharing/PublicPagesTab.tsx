import { useCallback, useEffect, useState } from 'react';
import { Button, CopyButton, cn, formatDate, formatRelative, plural } from '../../components/ui';
import { memoarApi } from '../../lib/api';
import { publicPageUrl, type PublicShare } from '../../lib/public-share';

const STATUS_LABEL: Record<PublicShare['status'], string> = { active: 'Live', unpublished: 'Unpublished', expired: 'Expired' };

/**
 * The account's public pages, read here rather than with the dashboard so the
 * rest of the page does not wait on them.
 */
export function PublicPagesTab({ onError }: { onError: (message: string | null) => void }) {
  const [shares, setShares] = useState<PublicShare[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => memoarApi.listPublicShares().then(setShares), []);
  useEffect(() => {
    load().catch((cause: unknown) => onError(cause instanceof Error ? cause.message : 'Public pages could not be read'));
  }, [load, onError]);

  const run = async (id: string, action: () => Promise<unknown>) => {
    setBusy(id);
    onError(null);
    try { await action(); await load(); } catch (cause) { onError(cause instanceof Error ? cause.message : 'The request failed'); } finally { setBusy(null); }
  };

  return (
    <section role="tabpanel" aria-label="Public pages">
      <div className="list-toolbar tab-toolbar">
        <span className="meta">A public page is made from a session's Share button. Anyone with its link can read it, signed out.</span>
      </div>
      <div className="row-list">
        {shares === null ? <p className="empty-note">Reading public pages</p> : null}
        {shares?.length === 0 ? <p className="empty-note">No public pages.</p> : null}
        {shares?.map((share) => (
          <div className="row share-row" key={share.id}>
            <span className={cn('dot', share.status === 'active' && 'dot-ok')} aria-hidden="true" />
            <span className="row-main">{share.title ?? 'Unpublished session'}</span>
            <span className="row-meta">{plural(share.viewCount, 'view')}</span>
            <span className="row-meta">{share.expiresAt ? `Expires ${formatDate(share.expiresAt)}` : 'No expiry'}</span>
            <span className="row-meta">Updated {formatRelative(share.publishedAt)}</span>
            <span className="row-meta status-cell">{STATUS_LABEL[share.status]}</span>
            <span className="row-actions">
              {share.status === 'active' ? (
                <>
                  <CopyButton value={publicPageUrl(share.slug)} label="Copy link" />
                  <Button size="sm" variant="ghost" disabled={busy === share.id} onClick={() => void run(share.id, async () => {
                    // New turns get the same scan and the same masking.
                    const review = await memoarApi.completeRedactionReview(share.sessionId);
                    await memoarApi.refreshPublicShare(share.id, { redactionReviewId: review.id });
                  })}>Update public copy</Button>
                  <Button size="sm" variant="ghost" disabled={busy === share.id} onClick={() => void run(share.id, () => memoarApi.unpublishPublicShare(share.id))}>Unpublish</Button>
                </>
              ) : null}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}
