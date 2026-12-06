import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '../components/ui';
import { Endorsement, Wordmark } from '../components/MemoarMark';
import { MemoarApiError, memoarApi, type DeviceSignIn } from '../lib/api';
import type { CurrentUser } from '../lib/types';

type Phase =
  | { kind: 'entering' }
  | { kind: 'looking' }
  | { kind: 'asking'; request: DeviceSignIn }
  | { kind: 'deciding'; request: DeviceSignIn }
  | { kind: 'done'; approved: boolean };

/** What to tell somebody whose code did not work, in words that say what to do next. */
export function deviceMessage(reason: unknown): string {
  if (reason instanceof MemoarApiError) {
    if (reason.code === 'device_code_unknown') return 'No sign-in is waiting for that code. Check it against the one in your terminal.';
    if (reason.code === 'device_code_expired') return 'That code has expired. Run memoar login again for a new one.';
    if (reason.code === 'device_code_used') return 'That code has already been used. Run memoar login again if your terminal is still waiting.';
    if (reason.code === 'browser_session_required') return 'Sign in to the web app to approve a terminal.';
    if (reason.status === 429) return 'Too many attempts. Wait a minute and try again.';
    return reason.message;
  }
  return reason instanceof Error && reason.message ? reason.message : 'The code could not be checked.';
}

/**
 * Approving a `memoar login` started in a terminal.
 *
 * The terminal prints a code and opens this page with it filled in. The code
 * is shown again here so it can be compared, because approving signs that
 * terminal in to this account.
 */
export function DeviceView({ initialCode = '', user = null }: { initialCode?: string | undefined; user?: CurrentUser | null }) {
  const [code, setCode] = useState(initialCode);
  const [phase, setPhase] = useState<Phase>(() => (initialCode ? { kind: 'looking' } : { kind: 'entering' }));
  const [error, setError] = useState<string | null>(null);
  const codeField = useRef<HTMLInputElement>(null);

  const settle = useCallback((typed: string, isActive: () => boolean = () => true) => {
    memoarApi.describeDeviceSignIn(typed).then((request) => {
      if (isActive()) setPhase({ kind: 'asking', request });
    }).catch((reason: unknown) => {
      if (!isActive()) return;
      setError(deviceMessage(reason));
      setPhase({ kind: 'entering' });
    });
  }, []);

  // A code from the address is looked up at once: it came from the terminal.
  useEffect(() => {
    if (!initialCode) return undefined;
    let active = true;
    settle(initialCode, () => active);
    return () => { active = false; };
  }, [initialCode, settle]);

  const lookUp = (typed: string) => {
    setPhase({ kind: 'looking' });
    setError(null);
    settle(typed);
  };

  useEffect(() => {
    if (phase.kind === 'entering') codeField.current?.focus();
  }, [phase.kind]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (code.trim()) lookUp(code);
  };

  const decide = async (request: DeviceSignIn, approve: boolean) => {
    setPhase({ kind: 'deciding', request });
    setError(null);
    try {
      await memoarApi.decideDeviceSignIn(request.userCode, approve);
      setPhase({ kind: 'done', approved: approve });
    } catch (reason) {
      setError(deviceMessage(reason));
      // A code that stopped being answerable goes back to the code field. Any
      // other failure leaves the question up, to be answered again.
      const codeGone = reason instanceof MemoarApiError && reason.code?.startsWith('device_code_');
      setPhase(codeGone ? { kind: 'entering' } : { kind: 'asking', request });
    }
  };

  let body;
  if (phase.kind === 'done') {
    body = (
      <>
        <h1>{phase.approved ? 'memoar CLI is signed in' : 'Sign-in denied'}</h1>
        <p role="status">
          {phase.approved
            ? 'You can close this tab and return to your terminal.'
            : 'Nothing was signed in. You can close this tab.'}
        </p>
      </>
    );
  } else if (phase.kind === 'asking' || phase.kind === 'deciding') {
    const { request } = phase;
    const busy = phase.kind === 'deciding';
    body = (
      <>
        <h1>Sign in memoar CLI on {request.clientName}?</h1>
        <p className="device-code" aria-label="Code">{request.userCode}</p>
        <p>Approve only if this code matches the one in your terminal.</p>
        {error ? <p className="error-note" role="alert">{error}</p> : null}
        <div className="device-actions">
          <Button variant="primary" disabled={busy} onClick={() => void decide(request, true)}>Approve</Button>
          <Button disabled={busy} onClick={() => void decide(request, false)}>Deny</Button>
        </div>
      </>
    );
  } else {
    const looking = phase.kind === 'looking';
    body = (
      <>
        <h1>Sign in memoar CLI</h1>
        <form onSubmit={submit} className="form-stack">
          <label className="field-label">The code in your terminal
            <input
              ref={codeField}
              value={code}
              onChange={(event) => setCode(event.target.value)}
              placeholder="BCDF-GHJK"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              aria-invalid={error !== null}
              required
            />
          </label>
          {error ? <p className="error-note" role="alert">{error}</p> : null}
          <Button type="submit" variant="primary" disabled={looking}>{looking ? 'Checking' : 'Continue'}</Button>
        </form>
      </>
    );
  }

  return (
    <div className="auth-page">
      <main className="auth-card">
        <p className="auth-brand"><Wordmark size={28} /></p>
        {body}
        <p className="auth-foot">{user && phase.kind !== 'done' ? `Signed in as ${user.email}` : ' '}</p>
      </main>
      <Endorsement />
    </div>
  );
}
