import { useEffect, useState } from 'react';
import { memoarApi } from '../lib/api';
import type { Machine, ViewId } from '../lib/types';
import { Button, PageHeader } from '../components/ui';
import { visitorOs } from './onboarding/detect-os';
import { SetupChecklist } from './onboarding/SetupChecklist';
import { setupProgress } from './onboarding/setup-progress';

const HOSTED_ENDPOINT = 'https://api.memoar.dev/v1';
/** How often the page asks the archive while it waits on another computer. */
const POLL_MS = 5000;

/**
 * Get started: install, approve, and the first sessions arriving. Every step
 * is read from the archive, which the page asks again every few seconds until
 * all three are done, and the commands are the ones the CLI accepts.
 */
export function OnboardingView({ machines, archived, onComplete, onRefresh, onNavigate }: {
  machines: Machine[];
  /** Sessions in the archive, counted by the server. */
  archived: number;
  onComplete: () => void;
  onRefresh: () => Promise<void>;
  onNavigate: (view: ViewId) => void;
}) {
  const endpoint = memoarApi.endpoint || 'https://your-memoar-endpoint/v1';
  // The CLI goes to the hosted archive by itself. Only a self-hosted one is named.
  const login = endpoint === HOSTED_ENDPOINT ? 'npx memoar login' : `npx memoar login --endpoint ${endpoint}`;
  const [preferred] = useState(visitorOs);

  // Null until the archive answers: the sentence drops the number rather than guess.
  const [connectorCount, setConnectorCount] = useState<number | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void memoarApi.getCapabilities()
      .then((capabilities) => {
        if (!active) return;
        setConnectorCount(capabilities.connectorCount);
        setVersion(capabilities.contractVersion);
      })
      .catch(() => { if (active) setConnectorCount(null); });
    return () => { active = false; };
  }, []);

  const progress = setupProgress(machines, archived);

  // What the page waits for happens on another computer, so it asks the archive.
  useEffect(() => {
    if (progress.complete) return undefined;
    let busy = false;
    const timer = window.setInterval(() => {
      if (busy || document.visibilityState === 'hidden') return;
      busy = true;
      void onRefresh().catch(() => undefined).finally(() => { busy = false; });
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [progress.complete, onRefresh]);

  return (
    <div className="page narrow-page">
      <PageHeader title="Get started" count={progress.complete ? 'Done' : 'This page updates by itself'} />

      <SetupChecklist progress={progress} version={version} preferred={preferred} login={login} connectorCount={connectorCount} />

      <section className="section">
        <div className="actions">
          <Button variant="primary" disabled={progress.sessions === 0} onClick={onComplete}>
            Open your sessions
          </Button>
        </div>
        <p className="meta">Captured sessions stay private until you share one, and sharing always starts with a redaction review.</p>
      </section>

      <section className="section">
        <h2 className="section-title">Next steps</h2>
        <ul className="next-steps">
          <li>
            <button type="button" className="link-button" onClick={() => onNavigate('agents')}>Connect your agents</button>
            <span className="meta"> Let your coding agents search this archive over MCP.</span>
          </li>
          <li>
            <button type="button" className="link-button" onClick={() => onNavigate('teams')}>Invite your team</button>
            <span className="meta"> Share sessions with the people you work with.</span>
          </li>
          <li>
            <button type="button" className="link-button" onClick={() => onNavigate('machines')}>See your machines</button>
            <span className="meta"> See which agents each computer captures.</span>
          </li>
        </ul>
      </section>
    </div>
  );
}
