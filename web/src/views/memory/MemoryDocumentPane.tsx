import { useEffect, useState } from 'react';
import { Button, cn, formatDate, plural } from '../../components/ui';
import { memoarApi } from '../../lib/api';
import { agentLabel } from '../../lib/source-labels';
import type { MemoryDocument, MemoryRevision } from '../../lib/types';
import { MemoryConvertPanel } from '../MemoryConvert';
import { MemoryRedactionPanel } from '../MemoryRedaction';
import { ChangedAt } from './ChangedAt';
import type { MemoryProject } from './memory-catalog';
import { MemoryText, RawToggle, readRawPreference, type LinkTargets } from './MemoryText';

/**
 * One captured file: where it applies, when it changed, what it says, and
 * what can be done with it.
 */
export function MemoryDocumentPane({ documentId, project, machineName, targets, onOpen, onBack, onChanged, onDeleted }: {
  documentId: string;
  project: MemoryProject;
  machineName: string | undefined;
  targets: LinkTargets;
  onOpen: (documentId: string) => void;
  /** Present when the file was opened from a memory folder. */
  onBack?: (() => void) | undefined;
  onChanged: (document: MemoryDocument) => void;
  onDeleted: (documentId: string) => void;
}) {
  const [detail, setDetail] = useState<{ document: MemoryDocument; revisions: MemoryRevision[] } | null>(null);
  const [showing, setShowing] = useState<string | null>(null);
  const [raw, setRaw] = useState(readRawPreference);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'review' | 'delete' | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    // The parent keys this pane by document, so a new document starts fresh.
    let cancelled = false;
    void memoarApi.getMemory(documentId)
      .then((loaded) => { if (!cancelled) { setDetail(loaded); setShowing(loaded.revisions[0]?.id ?? null); } })
      .catch((cause: unknown) => { if (!cancelled) setError(cause instanceof Error ? cause.message : 'That file could not be opened'); });
    return () => { cancelled = true; };
  }, [documentId]);

  if (!detail) {
    return error ? <p role="alert" className="error-note">{error}</p> : <p className="loading-line" role="status">Loading file</p>;
  }
  const { document, revisions } = detail;
  const revision = revisions.find((entry) => entry.id === showing) ?? revisions[0] ?? null;

  const review = async () => {
    setBusy('review');
    setError(null);
    try {
      const reviewed = await memoarApi.reviewMemory(document.id, document.contentHash);
      setDetail({ document: reviewed, revisions });
      onChanged(reviewed);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The review could not be recorded');
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    setBusy('delete');
    setError(null);
    try {
      await memoarApi.deleteMemory(document.id);
      onDeleted(document.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'That file could not be deleted');
      setBusy(null);
    }
  };

  return (
    <article className="memory-detail" aria-label={document.title}>
      <header className="memory-detail-head">
        {onBack ? <Button size="sm" variant="ghost" onClick={onBack}>Back to folder</Button> : null}
        <div className="memory-detail-title">
          <h2>{document.title}</h2>
          <div className="memory-detail-actions" role="group" aria-label="File actions">
            <RawToggle raw={raw} onChange={setRaw} />
            {confirmDelete ? (
              <>
                <Button size="sm" variant="danger" disabled={busy === 'delete'} onClick={() => void remove()}>{busy === 'delete' ? 'Deleting' : 'Delete from memoar'}</Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>Keep</Button>
              </>
            ) : <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(true)}>Delete</Button>}
          </div>
        </div>
        <p className="memory-detail-meta">
          <span className="tag" title={project.path ?? document.path}>{project.name}</span>
          {document.readers.map((reader) => <span key={reader} className="tag">{agentLabel(reader)}</span>)}
          {machineName ? <span>{machineName}</span> : null}
          <ChangedAt document={document} />
        </p>
        <p className="mono meta" title={document.path}>{document.path}</p>
        <p className="meta">To change this file, edit it on {machineName ?? 'its machine'}. memoar picks up the change on the next sync. Deleting it here removes the copy in memoar, not the file.</p>
      </header>

      {error ? <p role="alert" className="error-note">{error}</p> : null}
      <MemoryRedactionPanel document={document} busy={busy === 'review'} error={null} onReview={() => void review()} />

      <MemoryText document={document} text={revision?.text ?? ''} raw={raw} targets={targets} onOpen={onOpen} />

      <section className="memory-history" aria-label="History">
        <h3>History</h3>
        <p className="meta">{plural(revisions.length, 'version')}. A new version is kept each time the text changes.</p>
        <div className="memory-revisions" role="group" aria-label={plural(revisions.length, 'version')}>
          {revisions.map((entry, index) => (
            <button key={entry.id} type="button" aria-pressed={entry.id === revision?.id} className={cn('chip', entry.id === revision?.id && 'active')} onClick={() => setShowing(entry.id)}>
              {index === 0 ? 'Current' : `Changed ${formatDate(entry.modifiedAt ?? entry.capturedAt)}`}
              <span className="meta">{entry.size.toLocaleString('en')} B</span>
            </button>
          ))}
        </div>
      </section>

      <MemoryConvertPanel document={document} />
    </article>
  );
}
