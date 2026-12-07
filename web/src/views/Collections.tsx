import { useMemo, useState, type FormEvent } from 'react';
import { isPlainClick } from '../components/Shell';
import { Button, EmptyState, Modal, PageHeader, formatRelative, plural } from '../components/ui';
import type { Collection as CollectionType } from '../lib/types';
import { readDraft, writeDraft, type Draft } from './collections/draft';

/**
 * Every collection, one row each. A row opens the collection as its own page,
 * at /collections/:id, where its sessions are listed and more can be added.
 */
export function CollectionsView({ collections, onOpenCollection, onCreate }: {
  collections: CollectionType[];
  onOpenCollection: (collectionId: string) => void;
  /** Resolves to the new collection, which then opens. */
  onCreate: (name: string, description: string) => Promise<CollectionType | void>;
}) {
  // An interrupted form reopens on its draft, so the recovery is visible.
  const [restored] = useState(readDraft);
  const [createOpen, setCreateOpen] = useState(restored !== null);
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [name, setName] = useState(restored?.name ?? '');
  const [description, setDescription] = useState(restored?.description ?? '');

  const edit = (next: Draft) => {
    setName(next.name);
    setDescription(next.description);
    writeDraft(next);
  };

  const closeCreate = () => {
    setCreateOpen(false);
    setName('');
    setDescription('');
    setCreateError(null);
    writeDraft(null);
  };

  const filtered = useMemo(() => [...collections]
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .filter((collection) => `${collection.name} ${collection.description}`.toLocaleLowerCase().includes(query.toLocaleLowerCase())), [collections, query]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    setCreateError(null);
    try {
      const created = await onCreate(name.trim(), description.trim());
      closeCreate();
      if (created) onOpenCollection(created.id);
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : 'The collection could not be created');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="page collections-page">
      <PageHeader title="Collections" count={plural(collections.length, 'collection')}>
        {collections.length > 3 ? (
          <input className="filter-input" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Filter" aria-label="Filter collections" />
        ) : null}
        <Button size="sm" variant="primary" onClick={() => setCreateOpen(true)}>New collection</Button>
      </PageHeader>

      {collections.length === 0 ? (
        <EmptyState
          title="No collections yet."
          body="A collection groups sessions about one project or question. Choose New collection, then add sessions by searching the archive or by selecting them in the Sessions list."
        />
      ) : (
        <div className="row-list collections-table">
          <div className="row-head">
            <span className="row-main">Name</span>
            <span className="col-w-sessions">Sessions</span>
            <span className="col-w-updated">Updated</span>
          </div>
          {filtered.map((collection) => (
            <a
              key={collection.id}
              href={`/collections/${encodeURIComponent(collection.id)}`}
              className="row row-button"
              onClick={(event) => { if (isPlainClick(event)) { event.preventDefault(); onOpenCollection(collection.id); } }}
            >
              <span className="row-stack">
                <strong>{collection.name}</strong>
                {collection.description ? <span className="row-sub">{collection.description}</span> : null}
              </span>
              <span className="row-meta col-w-sessions">{plural(collection.sessionCount, 'session')}</span>
              <span className="row-meta col-w-updated">{formatRelative(collection.updatedAt)}</span>
            </a>
          ))}
        </div>
      )}

      <Modal open={createOpen} title="New collection" description="Private until you share it with a team." onClose={closeCreate}>
        <form onSubmit={(event) => void submit(event)}>
          <div className="modal-body">
            {restored ? <p className="field-hint">Restored from before you were asked to sign in again.</p> : null}
            <label className="field-label">Name<input value={name} onChange={(event) => edit({ name: event.target.value, description })} placeholder="Retrieval quality" autoFocus required /></label>
            <label className="field-label">Description<textarea value={description} onChange={(event) => edit({ name, description: event.target.value })} placeholder="What belongs here" rows={3} /></label>
            {createError ? <p role="alert" className="error-note">{createError}</p> : null}
          </div>
          <footer className="modal-actions"><Button variant="ghost" onClick={closeCreate}>Cancel</Button><Button type="submit" variant="primary" disabled={saving}>{saving ? 'Creating' : 'Create collection'}</Button></footer>
        </form>
      </Modal>
    </div>
  );
}
