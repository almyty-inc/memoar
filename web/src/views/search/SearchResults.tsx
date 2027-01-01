import { useRef, useState } from 'react';
import { AgentMark } from '../../components/AgentMark';
import { HighlightText, cn, formatRelative, plural } from '../../components/ui';
import { isPlainClick } from '../../components/Shell';
import { formatTurnSpan, spanLabel, turnSpan, type OpenSessionAt } from '../../lib/turn-span';
import type { SessionSummary } from '../../lib/types';
import { workspaceLabel } from '../../lib/workspace';
import { NoteCount } from '../timeline/NoteCount';
import { useListKeys } from '../timeline/use-list-keys';

/**
 * Results as two-line rows: the title, then the passage that matched, with
 * every query term marked. j and k move, Enter opens. A row a note matched
 * opens at the turns that note cites.
 */
export function SearchResults({ items, query, onOpen, onOpenAt }: {
  items: SessionSummary[];
  query: string;
  onOpen: (session: SessionSummary) => void;
  onOpenAt?: OpenSessionAt | undefined;
}) {
  const listRef = useRef<HTMLOListElement>(null);
  const [selected, setSelected] = useState<number | null>(null);
  useListKeys({ count: items.length, containerRef: listRef, selected, onMove: setSelected });

  return (
    <ol className="result-list" ref={listRef}>
      {items.map((session, index) => {
        const span = onOpenAt ? turnSpan(session.noteHit?.turnStart, session.noteHit?.turnEnd) : undefined;
        return (
        <li key={session.id} data-index={index}>
          <a
            href={`/sessions/${encodeURIComponent(session.id)}${span ? `?turns=${formatTurnSpan(span)}` : ''}`}
            className={cn('result-row', selected === index && 'row-selected')}
            onFocus={() => setSelected(index)}
            onClick={(event) => {
              if (!isPlainClick(event)) return;
              event.preventDefault();
              if (span && onOpenAt) onOpenAt(session.id, span);
              else onOpen(session);
            }}
          >
            <AgentMark source={session.source} label={session.sourceLabel} />
            <span className="result-body">
              <span className="result-title"><HighlightText text={session.title} query={query} /></span>
              {session.noteHit ? (
                <span className="result-snippet result-note-hit">
                  <span className="tag">Matched in a {session.noteHit.kind}{span ? `, ${spanLabel(span)}` : ''}</span>{' '}
                  <HighlightText text={session.noteHit.excerpt} query={query} />
                </span>
              ) : null}
              {(session.highlight || session.summary) && session.highlight !== session.noteHit?.excerpt ? (
                <span className="result-snippet"><HighlightText text={session.highlight ?? session.summary} query={query} /></span>
              ) : null}
              <span className="result-meta">
                <span>{session.sourceLabel}</span>
                <span className="mono">{workspaceLabel(session.workspace)}</span>
                <span>{plural(session.turnCount, 'turn')}</span>
                <NoteCount count={session.noteCount} />
                <span>{formatRelative(session.updatedAt)}</span>
              </span>
            </span>
          </a>
        </li>
        );
      })}
    </ol>
  );
}
