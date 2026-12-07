import type { Dispatch, SetStateAction } from 'react';
import { memoarApi } from '../lib/api';
import type { Collection, CurrentUser, DashboardState, Machine, SessionSummary, ViewId } from '../lib/types';
import { CollectionsView } from '../views/Collections';
import { CollectionPage } from '../views/collections/CollectionPage';
import { ImportView } from '../views/Import';
import { SettingsView } from '../views/Settings';
import { SharingView } from '../views/Sharing';

/**
 * Collections, or one collection as a page. A collection made, renamed or
 * deleted changes the list without a reload.
 */
export function CollectionsRoute({ collectionId, collections, machines, onOpen, onOpenCollection, onAllCollections, setDashboard }: {
  /** The collection the address names, from /collections/:id. */
  collectionId?: string | undefined;
  collections: Collection[];
  machines: Machine[];
  onOpen: (session: SessionSummary) => void;
  onOpenCollection: (collectionId: string) => void;
  onAllCollections: () => void;
  setDashboard: Dispatch<SetStateAction<DashboardState>>;
}) {
  if (collectionId) {
    const putCollection = (collection: Collection) => {
      setDashboard((current) => ({ ...current, collections: current.collections.map((each) => (each.id === collection.id ? collection : each)) }));
    };
    const dropCollection = (id: string) => {
      setDashboard((current) => ({ ...current, collections: current.collections.filter((each) => each.id !== id) }));
      onAllCollections();
    };
    return (
      <CollectionPage key={collectionId} collectionId={collectionId} collection={collections.find((each) => each.id === collectionId)}
        machines={machines} onOpenSession={onOpen} onBack={onAllCollections} onChanged={putCollection} onDeleted={dropCollection} />
    );
  }
  return <CollectionsView collections={collections} onOpenCollection={onOpenCollection} onCreate={async (name, description) => {
    const collection = await memoarApi.createCollection(name, description);
    setDashboard((current) => ({ ...current, collections: [collection, ...current.collections] }));
    return collection;
  }} />;
}

/** An upload, followed by a fresh dashboard so the new session is listed. */
export function ImportRoute({ machines, onOpen, reload }: {
  machines: Machine[];
  onOpen: (session: SessionSummary) => void;
  reload: () => Promise<void>;
}) {
  return <ImportView machines={machines} onOpen={onOpen} onImport={async (file, source, machineId, onProgress) => {
    const imported = await memoarApi.importArtifact(file, source, machineId, onProgress);
    await reload();
    return imported;
  }} />;
}

/** Shared links and transfers, each change followed by a fresh dashboard. */
export function SharingRoute({ dashboard, sessions, asOf, reload, navigate }: {
  dashboard: DashboardState;
  sessions: SessionSummary[];
  asOf: number;
  reload: () => Promise<void>;
  navigate: (view: ViewId) => void;
}) {
  return (
    <SharingView
      grants={dashboard.grants}
      transfers={dashboard.transfers}
      sessions={sessions}
      asOf={asOf}
      onAcceptTransfer={async (id) => { await memoarApi.acceptTransfer(id); await reload(); }}
      onDeclineTransfer={async (id) => { await memoarApi.declineTransfer(id); await reload(); }}
      onRevokeGrant={async (id) => { await memoarApi.revokeShareLink(id); await reload(); }}
      onTeams={() => navigate('teams')}
      onRequestTransfer={async (input) => {
        const review = await memoarApi.completeRedactionReview(input.sessionId);
        await memoarApi.requestTransfer({ ...input, redactionReviewId: review.id });
        await reload();
      }}
    />
  );
}

/** Settings, with a new API key added to the list without a reload. */
export function SettingsRoute({ dashboard, user, reload, setDashboard }: {
  dashboard: DashboardState;
  user: CurrentUser | null;
  reload: () => Promise<void>;
  setDashboard: Dispatch<SetStateAction<DashboardState>>;
}) {
  return (
    <SettingsView apiKeys={dashboard.apiKeys} user={user} onKeyRevoked={() => void reload()} mcpEndpoint={memoarApi.mcpEndpoint} onCreateKey={async (name, scopes) => {
      const created = await memoarApi.createApiKey(name, scopes);
      setDashboard((current) => ({ ...current, apiKeys: [created.apiKey, ...current.apiKeys] }));
      return created.secret;
    }} />
  );
}
