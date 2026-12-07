import { useEffect, useRef, useState } from 'react';
import { Button, plural } from '../../components/ui';
import { memoarApi } from '../../lib/api';
import type { Collection } from '../../lib/types';
import { CollectionChooser } from '../collections/CollectionChooser';

/**
 * What can be done with the ticked sessions: add them to a collection.
 *
 * The collections are read when the chooser opens, so one made on another
 * tab or by the MCP server since the page loaded is offered too.
 */
export function SelectionBar({ selected, onClear, onCollectionsChanged, onOpenCollection }: {
  selected: ReadonlySet<string>;
  onClear: () => void;
  onCollectionsChanged?: (() => void) | undefined;
  onOpenCollection?: ((collectionId: string) => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [collections, setCollections] = useState<Collection[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ id: string; text: string } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    let live = true;
    memoarApi.listCollections().then(
      (items) => { if (live) setCollections(items); },
      (failure: unknown) => { if (live) { setCollections([]); setError(failure instanceof Error ? failure.message : 'Collections could not be loaded'); } },
    );
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    const onPointer = (event: MouseEvent) => { if (!rootRef.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onPointer);
    return () => {
      live = false;
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onPointer);
    };
  }, [open]);

  const addTo = async (target: Collection | string) => {
    setBusy(true);
    setError(null);
    try {
      const collection = typeof target === 'string' ? await memoarApi.createCollection(target, '') : target;
      const ids = [...selected];
      await memoarApi.addSessionsToCollection(collection.id, ids);
      setDone({ id: collection.id, text: `Added ${plural(ids.length, 'session')} to ${collection.name}.` });
      setOpen(false);
      onClear();
      onCollectionsChanged?.();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The sessions could not be added');
    } finally {
      setBusy(false);
    }
  };

  if (selected.size === 0) {
    if (!done) return null;
    return (
      <div className="selection-bar" role="status">
        <span>{done.text}</span>
        {onOpenCollection ? <Button size="sm" variant="ghost" onClick={() => onOpenCollection(done.id)}>Open collection</Button> : null}
        <Button size="sm" variant="ghost" onClick={() => setDone(null)}>Dismiss</Button>
      </div>
    );
  }

  return (
    <div className="selection-bar" ref={rootRef} role="region" aria-label="Selected sessions">
      <strong>{plural(selected.size, 'session')} selected</strong>
      <div className="selection-actions">
        <Button size="sm" variant="primary" aria-expanded={open} onClick={() => { setDone(null); setCollections(null); setOpen((value) => !value); }}>Add to collection…</Button>
        <Button size="sm" variant="ghost" onClick={onClear}>Clear selection</Button>
      </div>
      {open ? (
        <div className="selection-popover">
          <CollectionChooser collections={collections} busy={busy} onChoose={(collection) => void addTo(collection)} onCreate={(name) => void addTo(name)} />
        </div>
      ) : null}
      {error ? <p role="alert" className="error-note">{error}</p> : null}
    </div>
  );
}
