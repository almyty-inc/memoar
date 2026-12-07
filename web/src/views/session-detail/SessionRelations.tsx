import { useEffect, useState, type MouseEvent, type ReactNode } from 'react';
import { isPlainClick } from '../../components/Shell';
import { formatDate, formatTime, plural } from '../../components/ui';
import { compactionLabel, hasRelations } from '../../lib/relations';
import type { RelatedSessions, SessionSummary } from '../../lib/types';

function SessionLink({ id, onOpen, children }: { id: string; onOpen: (id: string) => void; children: ReactNode }) {
  return (
    <a
      href={`/sessions/${encodeURIComponent(id)}`}
      onClick={(event: MouseEvent) => {
        if (!isPlainClick(event)) return;
        event.preventDefault();
        onOpen(id);
      }}
    >
      {children}
    </a>
  );
}

/**
 * Where a session sits among others: the session that ran it, the earlier and
 * later parts of its conversation when the context ran out, and the
 * sub-agents it ran. The list shows a conversation once, as its latest part,
 * so this is how the rest of it is reached.
 */
export function SessionRelations({ session, load, onOpen }: {
  session: SessionSummary;
  load: (sessionId: string) => Promise<RelatedSessions>;
  onOpen: (sessionId: string) => void;
}) {
  const linked = hasRelations(session);
  const [related, setRelated] = useState<RelatedSessions | null>(null);
  useEffect(() => {
    if (!linked) return undefined;
    let active = true;
    // Unavailable relations leave the transcript as it is. Nothing here is
    // needed to read it.
    load(session.id).then((value) => { if (active) setRelated(value); }).catch(() => undefined);
    return () => { active = false; };
  }, [linked, load, session.id]);

  if (!linked && !session.compactionCount) return null;
  const chain = related?.chain ?? [];
  const position = chain.findIndex((part) => part.id === session.id);
  const earlier = position > 0 ? chain[position - 1] : undefined;
  const later = position >= 0 ? chain[position + 1] : undefined;
  const subagents = related?.subagents ?? [];

  return (
    <section className="session-relations" aria-label="Related sessions">
      {session.parentSessionId ? (
        <p>Subagent session. <SessionLink id={session.parentSessionId} onOpen={onOpen}>Open the session that ran it</SessionLink></p>
      ) : null}
      {chain.length > 1 || session.compactionCount ? (
        <p className="session-relations-chain">
          {session.compactionCount ? <span>{compactionLabel(session.compactionCount)}</span> : null}
          {chain.length > 1 ? <span>Part {position + 1} of {chain.length}</span> : null}
          {earlier ? <SessionLink id={earlier.id} onOpen={onOpen}>Earlier part</SessionLink> : null}
          {later ? <SessionLink id={later.id} onOpen={onOpen}>Later part</SessionLink> : null}
        </p>
      ) : null}
      {subagents.length > 0 ? (
        <details className="session-relations-subagents">
          <summary>{plural(subagents.length, 'subagent')}</summary>
          <ol>
            {subagents.map((child) => (
              <li key={child.id}>
                <SessionLink id={child.id} onOpen={onOpen}>{child.title}</SessionLink>
                <span className="meta">{formatDate(child.createdAt)} {formatTime(child.createdAt)} · {plural(child.turnCount, 'turn')}</span>
              </li>
            ))}
          </ol>
        </details>
      ) : null}
    </section>
  );
}
