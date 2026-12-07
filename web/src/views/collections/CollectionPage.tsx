import { X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Menu } from '../../components/Menu';
import { isPlainClick } from '../../components/Shell';
import { Button, EmptyState, IconButton, plural } from '../../components/ui';
import { memoarApi } from '../../lib/api';
import type { Collection, Machine, SessionSummary } from '../../lib/types';
import { SessionRow } from '../timeline/SessionRow';
import { DeleteCollectionModal } from './DeleteCollectionModal';
import { InlineEdit } from './InlineEdit';
import { SessionPicker } from './SessionPicker';
import { useCollectionMembers } from './use-collection-members';

/**
 * One collection as a page: its name and description, edited in place, the
 * sessions in it as the same rows the Sessions list shows, and a way to add
 * more without leaving.
 */
export function CollectionPage({ collectionId, collection, machines, onOpenSession, onBack, onChanged, onDeleted }: {
  collectionId: string;
  /** Undefined while the archive's list is loading, or when there is no such collection. */
  collection: Collection | undefined;
  machines: Machine[];
  onOpenSession: (session: SessionSummary) => void;
  onBack: () => void;
  onChanged: (collection: Collection) => void;
  onDeleted: (collectionId: string) => void;
}) {
  const members = useCollectionMembers(collectionId);
  const [editing, setEditing] = useState<'name' | 'description' | null>(null);
  const [picking, setPicking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const machineNames = useMemo(() => new Map(machines.map((machine) => [machine.id, machine.name])), [machines]);
  const memberIds = useMemo(() => new Set(members.sessions?.map((session) => session.id) ?? []), [members.sessions]);

  const back = (
    <a href="/collections" className="link-button back-link" onClick={(event) => { if (isPlainClick(event)) { event.preventDefault(); onBack(); } }}>
      Collections
    </a>
  );

  if (!collection) {
    return (
      <div className="page collection-page">
        {back}
        {members.error
          ? <EmptyState title="This collection does not exist." body="It may have been deleted." action={<Button size="sm" onClick={onBack}>Show all collections</Button>} />
          : <p className="meta">Loading collection</p>}
      </div>
    );
  }

  const save = async (changes: { name?: string; description?: string }) => {
    onChanged(await memoarApi.updateCollection(collectionId, changes));
  };

  const add = async (sessionIds: string[]) => {
    onChanged(await members.add(sessionIds));
    setPicking(false);
  };

  const remove = async (sessionId: string) => {
    if (!await members.remove(sessionId)) return;
    onChanged({ ...collection, sessionCount: Math.max(0, collection.sessionCount - 1), updatedAt: new Date().toISOString() });
  };

  const count = members.sessions?.length ?? collection.sessionCount;

  return (
    <div className="page collection-page">
      {back}
      <header className="page-header collection-header">
        {editing === 'name' ? (
          <div className="collection-name-edit">
            <InlineEdit value={collection.name} label="Name" required editing onEdit={() => setEditing('name')} onDone={() => setEditing(null)} onSave={(name) => save({ name })}>
              {collection.name}
            </InlineEdit>
          </div>
        ) : (
          // Named explicitly: the editable text inside is a button called
          // "Edit name", and a heading takes its name from its content, so the
          // page title was announced as "Edit name" instead of the collection.
          <h1 aria-label={collection.name}>
            <InlineEdit value={collection.name} label="Name" required editing={false} onEdit={() => setEditing('name')} onDone={() => setEditing(null)} onSave={(name) => save({ name })}>
              {collection.name}
            </InlineEdit>
          </h1>
        )}
        <span className="page-count">{plural(count, 'session')}</span>
        <div className="page-actions">
          {/* An empty collection offers the button in its empty state instead. */}
          {picking || members.sessions?.length === 0 ? null : <Button size="sm" variant="primary" onClick={() => setPicking(true)}>Add sessions</Button>}
          <Menu label="More" trigger="More" items={[
            { label: 'Rename', onSelect: () => setEditing('name') },
            { label: 'Edit description', onSelect: () => setEditing('description') },
            { label: 'Delete collection', onSelect: () => setDeleting(true), danger: true },
          ]} />
        </div>
      </header>

      <div className="collection-description">
        <InlineEdit key={`description-${editing === 'description'}`} value={collection.description} label="Description" multiline editing={editing === 'description'} onEdit={() => setEditing('description')} onDone={() => setEditing(null)} onSave={(description) => save({ description })}>
          {collection.description || <span className="meta">Add a description</span>}
        </InlineEdit>
      </div>

      {picking ? <SessionPicker memberIds={memberIds} machines={machines} onAdd={add} onCancel={() => setPicking(false)} /> : null}

      {members.error ? <p role="alert" className="error-note">{members.error}</p> : null}

      {members.sessions === null ? <p className="meta">Loading sessions</p> : members.sessions.length === 0 ? (
        picking ? null : (
          <EmptyState
            title="No sessions in this collection yet."
            body="Add sessions by searching the archive, or select rows in the Sessions list and choose Add to collection."
            action={<Button size="sm" variant="primary" onClick={() => setPicking(true)}>Add sessions</Button>}
          />
        )
      ) : (
        <div className="collection-members" role="list" aria-label="Sessions in this collection">
          {members.sessions.map((session) => (
            <div key={session.id} className="collection-member" role="listitem">
              <SessionRow session={session} machineName={session.machineId ? machineNames.get(session.machineId) : undefined} selected={false} onOpen={onOpenSession} />
              <IconButton className="member-remove" label={`Remove ${session.title} from this collection`} onClick={() => void remove(session.id)}>
                <X size={15} />
              </IconButton>
            </div>
          ))}
        </div>
      )}

      <DeleteCollectionModal open={deleting} collection={collection} onClose={() => setDeleting(false)} onDeleted={onDeleted} />
    </div>
  );
}
