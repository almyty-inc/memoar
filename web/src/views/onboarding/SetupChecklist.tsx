import { Check } from 'lucide-react';
import type { ReactNode } from 'react';
import { CopyButton, cn, plural } from '../../components/ui';
import type { DesktopOs } from './detect-os';
import { DesktopDownloads } from './DesktopDownloads';
import type { SetupProgress } from './setup-progress';

interface Step {
  key: string;
  title: string;
  done: boolean;
  body: ReactNode;
}

/**
 * The three things a new account waits for, each ticked off as the archive
 * reports it. The first step not yet done is the one marked current.
 */
export function SetupChecklist({ progress, version, preferred, login, connectorCount }: {
  progress: SetupProgress;
  version: string | null;
  preferred: DesktopOs | null;
  /** The sign-in command for this archive. */
  login: string;
  /** Agents the archive can read, or null until it says. */
  connectorCount: number | null;
}) {
  const { approved, sessions, agents } = progress;
  const steps: Step[] = [
    {
      key: 'install',
      title: 'Install memoar on the computer you code on',
      done: progress.installed,
      body: (
        <>
          <DesktopDownloads version={version} preferred={preferred} />
          <p className="meta">Or in a terminal:</p>
          <div className="command install-command">
            <span className="prompt" aria-hidden="true">$</span><code>{login}</code><CopyButton value={login} label="Copy sign-in command" />
          </div>
          <p className="meta">
            Memoar reads {connectorCount === null ? 'the session stores your coding agents already write' : `${connectorCount} agents' session stores`} and their instruction files.
            {' '}The CLI offers background sync at sign-in. To review sources first, decline and run <code>npx memoar sources list</code>.
            {' '}Start background sync later with <code>npx memoar service install</code>.
          </p>
          <p className="meta">
            For ChatGPT or Claude conversations, open Chat accounts in the desktop app and connect each account you want to sync.
          </p>
        </>
      ),
    },
    {
      key: 'approve',
      title: 'Approve this computer',
      done: approved !== null,
      body: approved
        ? <p><strong>{approved.name}</strong> checked in.</p>
        : <p className="meta">memoar opens your browser and shows a code. Check that it matches the one in the app or terminal, then approve. The computer appears here once it checks in.</p>,
    },
    {
      key: 'sessions',
      title: 'Sessions arrive',
      done: sessions > 0,
      body: (
        <>
          <p className={sessions > 0 ? undefined : 'meta'}>
            {sessions > 0 ? `${plural(sessions, 'session')} so far.` : 'Waiting for the first session. The first upload can take a minute.'}
          </p>
          {agents.length > 0 ? <p className="meta">Agents found on this computer: {agents.join(', ')}.</p> : null}
        </>
      ),
    },
  ];
  const current = steps.find((step) => !step.done)?.key;

  return (
    <ol className="setup-steps" aria-label="Setup progress">
      {steps.map((step, index) => (
        <li key={step.key} className={cn(step.done && 'done', step.key === current && 'current')}>
          <span className="step-mark" aria-hidden="true">{step.done ? <Check size={11} strokeWidth={3} /> : index + 1}</span>
          <div className="setup-step-body">
            <h2 className="section-title">{step.title}<span className="sr-only">{step.done ? ', done' : ', not yet'}</span></h2>
            {step.body}
          </div>
        </li>
      ))}
    </ol>
  );
}
