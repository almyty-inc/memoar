import { useCallback, useMemo, useState } from 'react';
import { Button } from '../../components/ui';
import type { OpenSessionAt } from '../../lib/turn-span';
import type { MemoryDocument, MemoryFact } from '../../lib/types';
import { FactPane } from './FactPane';
import { GLOBAL_PROJECT, type MemoryItem } from './memory-catalog';
import { MemoryDocumentPane } from './MemoryDocumentPane';
import { MemoryFolderPane } from './MemoryFolderPane';
import { linkTargets } from './MemoryText';

/** A row of the list, or one file reached from a folder or a link. */
export type MemorySelection =
  | { type: 'item'; key: string }
  | { type: 'document'; id: string; from?: string };

/** The right-hand pane: whatever the selection names. */
export function MemoryDetail({ selection, catalog, documents, machineNames, onSelect, onClose, onOpenSession, onDocumentChanged, onDocumentDeleted, onFactChanged, onFactDeleted }: {
  selection: MemorySelection;
  catalog: MemoryItem[];
  documents: MemoryDocument[];
  machineNames: Map<string, string>;
  onSelect: (selection: MemorySelection) => void;
  onClose: () => void;
  onOpenSession?: OpenSessionAt | undefined;
  onDocumentChanged: (document: MemoryDocument) => void;
  onDocumentDeleted: (documentId: string) => void;
  onFactChanged: (fact: MemoryFact) => void;
  onFactDeleted: (factId: string) => void;
}) {
  const [names, setNames] = useState<Map<string, string>>(new Map());
  const keepNames = useCallback((next: Map<string, string>) => setNames(next), []);
  const item = selection.type === 'item' ? catalog.find((entry) => entry.key === selection.key) : undefined;
  const documentId = selection.type === 'document' ? selection.id : item?.type === 'file' ? item.document.id : null;
  const document = documentId ? documents.find((entry) => entry.id === documentId) : undefined;
  const owner = document ? catalog.find((entry) => (entry.type === 'file' && entry.document.id === document.id)
    || (entry.type === 'folder' && (entry.index?.id === document.id || entry.documents.some((member) => member.id === document.id)))) : undefined;
  const targets = useMemo(() => linkTargets(documents.filter((entry) => entry.machineId === document?.machineId), names), [documents, document?.machineId, names]);

  const openDocument = (id: string) => onSelect({ type: 'document', id, ...(owner?.type === 'folder' ? { from: owner.key } : {}) });
  const from = selection.type === 'document' ? selection.from : undefined;

  let body;
  if (item?.type === 'folder') {
    body = <MemoryFolderPane key={item.key} folder={item} machineName={machineNames.get(item.machineId)} onOpen={(id) => onSelect({ type: 'document', id, from: item.key })} onNames={keepNames} />;
  } else if (item?.type === 'fact') {
    body = <FactPane key={item.fact.id} fact={item.fact} project={item.project} onOpenSession={onOpenSession} onChanged={onFactChanged} onDeleted={onFactDeleted} />;
  } else if (document) {
    body = (
      <MemoryDocumentPane
        key={document.id}
        documentId={document.id}
        project={owner?.project ?? GLOBAL_PROJECT}
        machineName={machineNames.get(document.machineId)}
        targets={targets}
        onOpen={openDocument}
        onBack={from ? () => onSelect({ type: 'item', key: from }) : undefined}
        onChanged={onDocumentChanged}
        onDeleted={onDocumentDeleted}
      />
    );
  } else {
    body = <p className="meta">That is no longer in memory.</p>;
  }

  return (
    <div className="session-pane memory-pane">
      <div className="memory-pane-close"><Button size="sm" variant="ghost" onClick={onClose}>Close</Button></div>
      {body}
    </div>
  );
}
