import { useCallback, useMemo, useState } from 'react';
import type { SessionSummary, ShareGrant, Transfer } from '../lib/types';
import { Button, PageHeader, cn, formatDate, formatRelative, plural } from '../components/ui';
import { CopiesTab } from './sharing/CopiesTab';
import { PublicPagesTab } from './sharing/PublicPagesTab';
import { SendCopyModal } from './sharing/SendCopyModal';

type StatusFilter = 'all' | ShareGrant['status'];
type Tab = 'public' | 'links' | 'copies';

const STATUS_FILTERS: StatusFilter[] = ['all', 'active', 'revoked', 'expired'];

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export function SharingView({ grants, transfers, sessions, asOf, onAcceptTransfer, onDeclineTransfer, onRevokeGrant, onRequestTransfer, onTeams }: {
  grants: ShareGrant[];
  transfers: Transfer[];
  sessions: SessionSummary[];
  /** When the dashboard was loaded, used for expiry maths. */
  asOf: number;
  onAcceptTransfer: (id: string) => Promise<void>;
  onDeclineTransfer: (id: string) => Promise<void>;
  onRevokeGrant: (id: string) => Promise<void>;
  /** Sends a masked copy of a session to another account. Named for the API call. */
  onRequestTransfer: (input: { sessionId: string; recipientEmail: string }) => Promise<void>;
  onTeams?: () => void;
}) {
  const [tab, setTab] = useState<Tab>('public');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [sendOpen, setSendOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reportError = useCallback((message: string | null) => setError(message), []);

  const visibleGrants = useMemo(
    () => (status === 'all' ? grants : grants.filter((grant) => grant.status === status)),
    [grants, status],
  );

  // Every figure is derived from what is on screen.
  const stats = useMemo(() => ({
    active: grants.filter((grant) => grant.status === 'active').length,
    expiringThisWeek: grants.filter((grant) => {
      if (grant.status !== 'active' || !grant.expiresAt) return false;
      const at = new Date(grant.expiresAt).valueOf();
      return at > asOf && at - asOf <= WEEK_MS;
    }).length,
    waiting: transfers.filter((transfer) => transfer.status === 'pending' && transfer.direction === 'incoming').length,
  }), [grants, transfers, asOf]);

  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The request failed');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="page sharing-page">
      <PageHeader title="Shared">
        {onTeams ? <Button size="sm" variant="ghost" onClick={onTeams}>Teams</Button> : null}
        <Button size="sm" disabled={sessions.length === 0} onClick={() => setSendOpen(true)}>Send a copy</Button>
      </PageHeader>

      <p className="summary-line">
        <span>{stats.active} active {stats.active === 1 ? 'link' : 'links'}</span>
        <span>{stats.expiringThisWeek} {stats.expiringThisWeek === 1 ? 'link expires' : 'links expire'} this week</span>
        <span>{plural(stats.waiting, 'copy', 'copies')} waiting for you</span>
      </p>

      {error ? <div className="notice notice-error" role="alert"><p><strong>Sharing action failed.</strong> {error}</p></div> : null}

      <div className="tabs" role="tablist" aria-label="Sharing sections">
        <button role="tab" aria-selected={tab === 'public'} onClick={() => setTab('public')} type="button">Public pages</button>
        <button role="tab" aria-selected={tab === 'links'} onClick={() => setTab('links')} type="button">Links <span className="count">{grants.length}</span></button>
        {/* Both counts are what the tab holds. */}
        <button role="tab" aria-selected={tab === 'copies'} onClick={() => setTab('copies')} type="button">Copies <span className="count">{transfers.length}</span></button>
      </div>

      {tab === 'public' ? <PublicPagesTab onError={reportError} /> : null}
      {tab === 'links' ? (
        <section role="tabpanel" aria-label="Share links">
          <div className="list-toolbar tab-toolbar">
            <label>
              <span className="sr-only">Filter by status</span>
              <select className="select-plain" value={status} onChange={(event) => setStatus(event.target.value as StatusFilter)}>
                {STATUS_FILTERS.map((option) => <option key={option} value={option}>{option === 'all' ? 'All statuses' : option.charAt(0).toUpperCase() + option.slice(1)}</option>)}
              </select>
            </label>
            <span className="meta">Private links made before public pages. They keep working until revoked.</span>
          </div>
          <div className="row-list">
            {visibleGrants.length === 0 ? <p className="empty-note">No {status === 'all' ? '' : `${status} `}share links.</p> : null}
            {visibleGrants.map((grant) => (
              // No token here: a share token is shown once, when the link is made.
              <div className="row share-row" key={grant.id}>
                <span className={cn('dot', grant.status === 'active' && 'dot-ok')} aria-hidden="true" />
                <span className="row-main">{grant.sessionTitle}</span>
                <span className="row-meta">{grant.permission === 'viewer' ? 'Can view' : 'Can import'}</span>
                <span className="row-meta">{grant.expiresAt ? `Expires ${formatDate(grant.expiresAt)}` : 'No expiry'}</span>
                <span className="row-meta">Created {formatRelative(grant.createdAt)}</span>
                <span className="row-meta status-cell">{grant.status.charAt(0).toUpperCase() + grant.status.slice(1)}</span>
                <span className="row-actions">
                  {grant.status === 'active' ? (
                    <Button size="sm" variant="ghost" disabled={busy === grant.id} onClick={() => void run(grant.id, () => onRevokeGrant(grant.id))}>Revoke</Button>
                  ) : null}
                </span>
              </div>
            ))}
          </div>
        </section>
      ) : null}
      {tab === 'copies' ? (
        <CopiesTab
          transfers={transfers}
          busy={busy}
          onAccept={(id) => void run(id, () => onAcceptTransfer(id))}
          onDecline={(id) => void run(id, () => onDeclineTransfer(id))}
        />
      ) : null}

      <SendCopyModal
        open={sendOpen}
        sessions={sessions}
        busy={busy === 'send'}
        onClose={() => setSendOpen(false)}
        onSubmit={(input) => void run('send', async () => {
          await onRequestTransfer(input);
          setSendOpen(false);
          setTab('copies');
        })}
      />
    </div>
  );
}
