import { Fragment, memo, useCallback, useEffect, useRef, useState } from 'react';
import { AgentMark } from '../../components/AgentMark';
import { Button, cn, formatNumber, formatTime } from '../../components/ui';
import { turnAnchor, type SessionNote } from '../../lib/notes';
import { inSpan, type TurnSpan } from '../../lib/turn-span';
import type { SessionDetailData } from '../../lib/types';
import { BlockView } from './BlockView';
import { InlineNotes } from './InlineNotes';
import { buildTurnViews, type TurnView } from './transcript-model';
import { placeNotes, type TurnNotes } from './transcript-notes';
import { useTurnFocus } from './use-turn-focus';

const NO_NOTES: readonly SessionNote[] = [];

function roleLabel(role: string, sourceLabel: string): string {
  if (role === 'user') return 'You';
  if (role === 'assistant') return sourceLabel;
  if (role === 'tool') return 'Tool';
  return 'System';
}

/**
 * The conversation, turn by turn. A tool result is drawn inside the call that
 * produced it, so the turn after a call does not repeat its output as a loose
 * block. A turn left with nothing to show is skipped.
 *
 * Each turn is a memoised row. Appending a page, or the app re-rendering
 * because another transcript arrived in the cache, draws only the rows that
 * changed rather than parsing every message's markdown again.
 */
export function Transcript({ detail, notes = NO_NOTES, focus, showThinking, setShowThinking, onLoadMore }: {
  detail: SessionDetailData;
  /** Notes on the session. Those bound to a turn or block are drawn at that place. */
  notes?: readonly SessionNote[] | undefined;
  /** Turns a note, summary or fact cites: highlighted, and scrolled to once loaded. */
  focus?: TurnSpan | undefined;
  showThinking: boolean;
  setShowThinking: (value: boolean) => void;
  onLoadMore?: (() => Promise<void>) | undefined;
}) {
  const [model, setModel] = useState(() => {
    const views = buildTurnViews(detail.turns);
    return { turns: detail.turns, notes, views, placed: placeNotes(views, notes) };
  });
  let { views, placed } = model;
  if (model.turns !== detail.turns || model.notes !== notes) {
    views = model.turns === detail.turns ? model.views : buildTurnViews(detail.turns, model.views);
    placed = placeNotes(views, notes, model.placed);
    setModel({ turns: detail.turns, notes, views, placed });
  }
  const { source, sourceLabel } = detail.session;
  useTurnFocus(focus, views, Boolean(detail.nextCursor), onLoadMore);

  return (
    <>
    <ol className="transcript">
      {views.map((view) => (
        <TurnRow key={view.turn.id} view={view} notes={placed.get(view.turn.id)} cited={inSpan(focus, view.turn.ordinal)} source={source} sourceLabel={sourceLabel} showThinking={showThinking} setShowThinking={setShowThinking} />
      ))}
    </ol>
    {detail.nextCursor && onLoadMore ? (
      <MoreTurns loaded={detail.turns.length} total={detail.session.turnCount} onLoadMore={onLoadMore} />
    ) : null}
    </>
  );
}

const TurnRow = memo(function TurnRow({ view, notes, cited, source, sourceLabel, showThinking, setShowThinking }: {
  view: TurnView;
  /** Absent for a turn without notes, and the same object while its notes do not change. */
  notes: TurnNotes | undefined;
  /** Inside the span a note, summary or fact cites. */
  cited: boolean;
  source: string;
  sourceLabel: string;
  showThinking: boolean;
  setShowThinking: (value: boolean) => void;
}) {
  const { turn, blocks, results } = view;
  return (
    <li id={turnAnchor(turn.id)} data-ordinal={turn.ordinal} aria-current={cited ? 'location' : undefined}
      className={cn('turn', `turn-${turn.role}`, notes && 'turn-has-notes', cited && 'turn-cited')}>
      <div className="turn-head">
        {turn.role === 'assistant' ? <AgentMark source={source} label={sourceLabel} size={22} /> : null}
        <span className={turn.role === 'user' ? 'turn-role sr-only' : 'turn-role'}>{roleLabel(turn.role, sourceLabel)}</span>
        <span className="turn-time">{formatTime(turn.createdAt)}</span>
        {turn.model ? <span className="turn-model">{turn.model}</span> : null}
        {turn.tokens ? <span className="turn-tokens">{formatNumber(turn.tokens.input)} in, {formatNumber(turn.tokens.output)} out</span> : null}
      </div>
      <div className="turn-body">
        {blocks.map((block) => {
          const atBlock = notes?.byBlock.get(block.id);
          const drawn = <BlockView key={block.id} block={block} results={results} showThinking={showThinking} onShowThinking={setShowThinking} />;
          return atBlock ? <Fragment key={block.id}>{drawn}<InlineNotes notes={atBlock} /></Fragment> : drawn;
        })}
        {notes && notes.atEnd.length > 0 ? <InlineNotes notes={notes.atEnd} /> : null}
      </div>
    </li>
  );
});

/**
 * The end of what is loaded. It fetches the next page when it scrolls into
 * view, and is a button for anyone who would rather press it.
 */
function MoreTurns({ loaded, total, onLoadMore }: { loaded: number; total: number; onLoadMore: () => Promise<void> }) {
  const ref = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const more = useCallback(() => {
    setLoading(true);
    setFailed(false);
    onLoadMore().catch(() => setFailed(true)).finally(() => setLoading(false));
  }, [onLoadMore]);

  useEffect(() => {
    const node = ref.current;
    if (!node || failed || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) more();
    }, { rootMargin: '800px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [more, failed, loaded]);

  return (
    <div ref={ref} className="actions section-foot">
      <Button size="sm" disabled={loading} onClick={more}>
        {loading ? 'Loading turns' : failed ? 'Could not load more turns. Try again' : 'Load more turns'}
      </Button>
      <span className="meta">{formatNumber(loaded)} of {formatNumber(total)} turns</span>
    </div>
  );
}
