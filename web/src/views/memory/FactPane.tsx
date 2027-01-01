import { useState } from 'react';
import { Markdown } from '../../components/Markdown';
import { Button } from '../../components/ui';
import { memoarApi } from '../../lib/api';
import { authorLabel } from '../../lib/notes';
import { spanLabel, turnSpan, type OpenSessionAt } from '../../lib/turn-span';
import { MEMORY_FACT_KINDS, type MemoryFact, type MemoryFactKind } from '../../lib/types';
import { ChangedAt } from './ChangedAt';
import { FACT_KIND_LABELS, FACT_ORIGIN_LABELS } from './fact-labels';
import type { MemoryProject } from './memory-catalog';

/**
 * One saved fact: what it says, where it came from, and the actions on it.
 * Agents read it through `export_project_memory` for its project.
 */
export function FactPane({ fact, project, onOpenSession, onChanged, onDeleted }: {
  fact: MemoryFact;
  project: MemoryProject;
  onOpenSession?: OpenSessionAt | undefined;
  onChanged: (fact: MemoryFact) => void;
  onDeleted: (factId: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [markdown, setMarkdown] = useState(fact.markdown);
  const [topic, setTopic] = useState(fact.topic ?? '');
  const [kind, setKind] = useState<MemoryFactKind>(fact.kind);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      onChanged(await memoarApi.updateMemoryFact(fact.id, { markdown: markdown.trim(), topic: topic.trim(), kind }));
      setEditing(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The fact could not be saved');
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await memoarApi.deleteMemoryFact(fact.id);
      onDeleted(fact.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The fact could not be deleted');
      setBusy(false);
    }
  };

  const span = turnSpan(fact.turnStart, fact.turnEnd);
  const turns = span ? `, ${spanLabel(span)}` : '';
  return (
    <article className="memory-detail" aria-label={fact.topic ?? 'Fact'}>
      <header className="memory-detail-head">
        <div className="memory-detail-title">
          <h2>{fact.topic ?? FACT_KIND_LABELS[fact.kind]}</h2>
          <div className="memory-detail-actions" role="group" aria-label="Fact actions">
            {editing ? null : <Button size="sm" onClick={() => setEditing(true)}>Edit</Button>}
            {onOpenSession && span ? (
              <Button size="sm" variant="ghost" onClick={() => onOpenSession(fact.sessionId, span)}>Show source turns</Button>
            ) : onOpenSession ? <Button size="sm" variant="ghost" onClick={() => onOpenSession(fact.sessionId)}>Open session</Button> : null}
            {confirmDelete ? (
              <>
                <Button size="sm" variant="danger" disabled={busy} onClick={() => void remove()}>Delete fact</Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>Keep</Button>
              </>
            ) : <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(true)}>Delete</Button>}
          </div>
        </div>
        <p className="memory-detail-meta">
          <span className="tag" title={project.path ?? undefined}>{project.name}</span>
          <span className="tag">{fact.noteKind === 'summary' ? 'Summary' : FACT_KIND_LABELS[fact.kind]}</span>
          <span>{FACT_ORIGIN_LABELS[fact.origin]}</span>
          <span className="inline-note-author">By {authorLabel(fact.author)}</span>
          <ChangedAt at={fact.updatedAt} />
        </p>
        <p className="meta">From the session {fact.sessionTitle ? <strong>{fact.sessionTitle}</strong> : fact.sessionId}{turns}. Agents connected to memoar read it with the project memory of {project.name}.</p>
      </header>

      {error ? <p role="alert" className="error-note">{error}</p> : null}

      {editing ? (
        <div className="fact-draft">
          <div className="fact-draft-head">
            <select aria-label="Kind of fact" value={kind} onChange={(event) => setKind(event.target.value as MemoryFactKind)}>
              {MEMORY_FACT_KINDS.map((value) => <option key={value} value={value}>{FACT_KIND_LABELS[value]}</option>)}
            </select>
            <input aria-label="Topic" placeholder="Topic (optional)" value={topic} onChange={(event) => setTopic(event.target.value)} />
          </div>
          <textarea aria-label="Fact" rows={6} value={markdown} onChange={(event) => setMarkdown(event.target.value)} />
          <div className="modal-actions">
            <Button variant="ghost" onClick={() => { setEditing(false); setMarkdown(fact.markdown); setTopic(fact.topic ?? ''); setKind(fact.kind); }}>Cancel</Button>
            <Button variant="primary" disabled={busy || markdown.trim() === ''} onClick={() => void save()}>{busy ? 'Saving' : 'Save changes'}</Button>
          </div>
        </div>
      ) : <Markdown text={fact.markdown} />}
    </article>
  );
}
