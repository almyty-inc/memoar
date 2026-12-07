import { useEffect, useState } from 'react';
import { Button } from '../components/ui';
import { Endorsement, Wordmark } from '../components/MemoarMark';
import { MemoarApiError, memoarApi, type OAuthConsentRequest } from '../lib/api';
import type { CurrentUser } from '../lib/types';

type Phase =
  | { kind: 'loading' }
  | { kind: 'asking'; request: OAuthConsentRequest }
  | { kind: 'deciding'; request: OAuthConsentRequest }
  | { kind: 'leaving'; approved: boolean }
  | { kind: 'failed'; message: string };

/** What each scope lets the app do, in the words a person decides on. */
export const SCOPE_WORDS: Record<string, string> = {
  'mcp:use': 'Read your archived sessions and memory files',
  'archive:write': 'Save notes, annotations and collections to your archive',
};

/** Why a request cannot be answered, in words that say what to do next. */
export function consentMessage(reason: unknown): string {
  if (reason instanceof MemoarApiError) {
    if (reason.code === 'oauth_request_unknown') return 'No app is waiting for approval at this address. Start connecting again from the app.';
    if (reason.code === 'oauth_request_expired') return 'This request has expired. Start connecting again from the app.';
    if (reason.code === 'oauth_request_used') return 'This request was already answered. Return to the app.';
    if (reason.code === 'browser_session_required') return 'Sign in to the web app to connect an app.';
    return reason.message;
  }
  return reason instanceof Error && reason.message ? reason.message : 'The request could not be loaded.';
}

/**
 * Approving an MCP connector, such as claude.ai or ChatGPT, that asked for
 * access to this archive over OAuth.
 *
 * The app's name is whatever it called itself when it registered, so the
 * host the answer goes to is shown beside it. Approving sends the browser back
 * to that host with a one-time code. Connected apps can be revoked in Settings.
 */
export function OAuthConsentView({
  handle,
  user = null,
  navigate = (url: string) => { window.location.assign(url); },
}: {
  handle?: string | undefined;
  user?: CurrentUser | null;
  navigate?: (url: string) => void;
}) {
  const [phase, setPhase] = useState<Phase>(() => (handle ? { kind: 'loading' } : { kind: 'failed', message: consentMessage(new MemoarApiError(404, '', { code: 'oauth_request_unknown' })) }));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!handle) return undefined;
    let active = true;
    memoarApi.describeOAuthRequest(handle).then((request) => {
      if (active) setPhase({ kind: 'asking', request });
    }).catch((reason: unknown) => {
      if (active) setPhase({ kind: 'failed', message: consentMessage(reason) });
    });
    return () => { active = false; };
  }, [handle]);

  const decide = async (request: OAuthConsentRequest, approve: boolean) => {
    if (!handle) return;
    setPhase({ kind: 'deciding', request });
    setError(null);
    try {
      const { redirectTo } = await memoarApi.decideOAuthRequest(handle, approve);
      setPhase({ kind: 'leaving', approved: approve });
      navigate(redirectTo);
    } catch (reason) {
      const gone = reason instanceof MemoarApiError && reason.code?.startsWith('oauth_request_');
      if (gone) setPhase({ kind: 'failed', message: consentMessage(reason) });
      else {
        setError(consentMessage(reason));
        setPhase({ kind: 'asking', request });
      }
    }
  };

  let body;
  if (phase.kind === 'loading') {
    body = <p role="status">Loading the request</p>;
  } else if (phase.kind === 'failed') {
    body = (
      <>
        <h1>Cannot connect this app</h1>
        <p role="alert" className="error-note">{phase.message}</p>
      </>
    );
  } else if (phase.kind === 'leaving') {
    body = (
      <>
        <h1>{phase.approved ? 'App connected' : 'Access denied'}</h1>
        <p role="status">Returning to the app.</p>
      </>
    );
  } else {
    const { request } = phase;
    const busy = phase.kind === 'deciding';
    body = (
      <>
        <h1>Connect {request.clientName} to memoar?</h1>
        <p>
          The answer goes to <strong>{request.redirectHost}</strong>
          {request.clientUri ? <> for <span className="meta">{request.clientUri}</span></> : null}.
          Approve only if you started connecting this app.
        </p>
        <p className="field-label">It will be able to</p>
        <ul aria-label="Requested access">
          {request.scopes.map((scope) => <li key={scope}>{SCOPE_WORDS[scope] ?? scope}</li>)}
        </ul>
        <p className="meta">You can disconnect it at any time in Settings, under Connected apps.</p>
        {error ? <p className="error-note" role="alert">{error}</p> : null}
        <div className="device-actions">
          <Button variant="primary" disabled={busy} onClick={() => void decide(request, true)}>Approve</Button>
          <Button disabled={busy} onClick={() => void decide(request, false)}>Deny</Button>
        </div>
      </>
    );
  }

  return (
    <div className="auth-page">
      <main className="auth-card">
        <p className="auth-brand"><Wordmark size={28} /></p>
        {body}
        <p className="auth-foot">{user && phase.kind !== 'leaving' ? `Signed in as ${user.email}` : ' '}</p>
      </main>
      <Endorsement />
    </div>
  );
}
