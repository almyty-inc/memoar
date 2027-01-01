import { memoarApi } from '../lib/api';
import { formatTurnSpan, type TurnSpan } from '../lib/turn-span';
import type { Collection, Machine, SessionDetailData } from '../lib/types';
import { SessionDetailView } from './SessionDetail';

/** The transcript pane, wired to the archive. */
export function SessionPane({ userId, detail, collections, machines, focusTurns, onBack, onChanged, onDeleted, onLoadMore, onOpenSession }: {
  userId?: string | undefined;
  detail: SessionDetailData;
  onLoadMore?: (() => Promise<void>) | undefined;
  onOpenSession?: ((sessionId: string) => void) | undefined;
  /** The turns the address cites, from /sessions/:id?turns=. */
  focusTurns?: TurnSpan | undefined;
  collections: Collection[];
  machines: Machine[];
  onBack: () => void;
  onChanged: () => void;
  onDeleted: () => void;
}) {
  return (
    <SessionDetailView
      // A new span from the address is a new view, so it highlights and scrolls again.
      key={`${detail.session.id}:${focusTurns ? formatTurnSpan(focusTurns) : ''}`}
      userId={userId}
      focusTurns={focusTurns}
      detail={detail}
      collections={collections}
      machines={machines}
      onArchiveChanged={onChanged}
      onBack={onBack}
      onBuildPack={(query, budget, freshness) => memoarApi.buildPack(query, budget, freshness)}
      onConvert={(target, workspacePath) => memoarApi.requestConversion(detail.session.id, target, workspacePath)}
      onConversionStatus={(jobId) => memoarApi.getConversion(jobId)}
      onDeleted={onDeleted}
      onLoadMore={onLoadMore}
      onOpenSession={onOpenSession}
    />
  );
}
