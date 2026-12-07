import { useEffect, useState } from 'react';
import { memoarApi, type ConnectedApp } from '../../lib/api';
import { Button, formatDate, formatRelative } from '../../components/ui';

/**
 * Apps connected over OAuth, such as claude.ai or ChatGPT connectors.
 *
 * Each row is one approval. Revoking ends the app's access at once: its
 * access tokens stop working on their next use and its refresh token is
 * refused, so the app has to ask again.
 */
export function ConnectedAppsTab() {
  const [apps, setApps] = useState<ConnectedApp[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    memoarApi.listConnectedApps().then((result) => {
      if (active) setApps(result.items);
    }).catch((error: unknown) => {
      if (active) setLoadError(error instanceof Error ? error.message : 'Connected apps could not be loaded');
    });
    return () => { active = false; };
  }, []);

  const revoke = async (app: ConnectedApp) => {
    setRevoking(app.id);
    setRevokeError(null);
    try {
      await memoarApi.revokeConnectedApp(app.id);
      setApps((current) => current?.filter((item) => item.id !== app.id) ?? null);
    } catch (error) {
      setRevokeError(error instanceof Error ? error.message : `${app.clientName} could not be disconnected`);
    } finally {
      setRevoking(null);
    }
  };

  return (
    <section className="settings-section">
      <header>
        <div>
          <h2>Connected apps</h2>
          <p>MCP clients you approved in the browser, such as claude.ai or ChatGPT connectors. Revoking one disconnects it at once.</p>
        </div>
      </header>
      {loadError ? <p role="alert" className="error-note">{loadError}</p> : null}
      {apps === null && !loadError ? <p className="empty-note" role="status">Loading</p> : null}
      <div className="row-list">
        {apps?.length === 0 ? <p className="empty-note">No apps connected. Add memoar as a connector in your MCP client to connect one.</p> : null}
        {apps?.map((app) => (
          <div className="row" key={app.id}>
            <strong className="row-name">{app.clientName}</strong>
            <span className="row-main meta">{app.scopes.includes('archive:write') ? 'Read and write' : 'Read only'}</span>
            <span className="row-meta">{app.lastUsedAt ? `Used ${formatRelative(app.lastUsedAt)}` : 'Never used'}</span>
            <span className="row-meta">Connected {formatDate(app.connectedAt)}</span>
            <Button size="sm" variant="ghost" aria-label={`Revoke ${app.clientName}`} disabled={revoking === app.id} onClick={() => void revoke(app)}>Revoke</Button>
          </div>
        ))}
      </div>
      {revokeError ? <p role="alert" className="error-note">{revokeError}</p> : null}
    </section>
  );
}
