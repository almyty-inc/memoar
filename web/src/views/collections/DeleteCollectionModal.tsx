import { useState } from 'react';
import { Button, Modal, plural } from '../../components/ui';
import { memoarApi } from '../../lib/api';
import type { Collection } from '../../lib/types';

/** The one confirmation on these pages: deleting cannot be undone. */
export function DeleteCollectionModal({ open, collection, onClose, onDeleted }: {
  open: boolean;
  collection: Collection;
  onClose: () => void;
  onDeleted: (collectionId: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await memoarApi.deleteCollection(collection.id);
      onDeleted(collection.id);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The collection could not be deleted');
      setBusy(false);
    }
  };

  return (
    <Modal open={open} title={`Delete ${collection.name}?`} onClose={onClose}>
      <div className="modal-body">
        <p>The collection goes. The {plural(collection.sessionCount, 'session')} in it stay in the archive.</p>
        {error ? <p role="alert" className="error-note">{error}</p> : null}
      </div>
      <footer className="modal-actions">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="danger" disabled={busy} onClick={() => void confirm()}>{busy ? 'Deleting' : 'Delete collection'}</Button>
      </footer>
    </Modal>
  );
}
