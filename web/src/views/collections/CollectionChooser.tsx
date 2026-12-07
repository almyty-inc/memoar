import { useState, type FormEvent } from 'react';
import { Button, plural } from '../../components/ui';
import type { Collection } from '../../lib/types';

/**
 * Where to put the chosen sessions: one of the reader's collections, or a new
 * one named right here. Creating does not leave the list for another screen.
 */
export function CollectionChooser({ collections, busy, onChoose, onCreate }: {
  /** Null while the list loads. */
  collections: Collection[] | null;
  busy: boolean;
  onChoose: (collection: Collection) => void;
  onCreate: (name: string) => void;
}) {
  const [name, setName] = useState('');

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    onCreate(trimmed);
  };

  return (
    <div className="collection-chooser">
      {collections === null ? <p className="meta">Loading collections</p> : (
        <div className="choice-list" role="group" aria-label="Collections">
          {collections.map((collection) => (
            <button key={collection.id} type="button" className="choice" disabled={busy} onClick={() => onChoose(collection)}>
              <strong>{collection.name}</strong>
              <small className="meta">{plural(collection.sessionCount, 'session')}</small>
            </button>
          ))}
        </div>
      )}
      <form className="inline-form chooser-new" onSubmit={submit}>
        <label className="sr-only" htmlFor="chooser-new-name">New collection name</label>
        <input id="chooser-new-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="New collection" />
        <Button type="submit" size="sm" disabled={busy || !name.trim()}>Create and add</Button>
      </form>
    </div>
  );
}
