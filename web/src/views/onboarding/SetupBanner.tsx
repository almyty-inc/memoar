import { useState } from 'react';
import { Button } from '../../components/ui';
import type { Machine } from '../../lib/types';
import { setupProgress } from './setup-progress';

const KEY = 'memoar.setup-banner-dismissed';

function readDismissed(): boolean {
  try {
    return window.localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

function writeDismissed(): void {
  try {
    window.localStorage.setItem(KEY, '1');
  } catch {
    // Storage can be blocked. The banner then hides for this visit only.
  }
}

/**
 * A reminder on Sessions while setup is unfinished. It names the next step,
 * leads to Get started, and stays closed once dismissed in this browser.
 */
export function SetupBanner({ machines, archived, onOpen }: {
  machines: Machine[];
  archived: number;
  onOpen: () => void;
}) {
  const [dismissed, setDismissed] = useState(readDismissed);
  const progress = setupProgress(machines, archived);
  if (dismissed || progress.complete) return null;

  const done = [progress.installed, progress.approved !== null, progress.sessions > 0].filter(Boolean).length;
  const next = !progress.installed
    ? 'Install memoar on the computer you code on.'
    : progress.approved === null
      ? 'Approve your computer in the browser.'
      : 'Waiting for the first sessions to arrive.';

  return (
    <section className="notice setup-banner" role="status" aria-label="Finish setting up">
      <p><strong>Finish setting up</strong> {done} of 3 steps done. {next}</p>
      <div className="actions">
        <Button size="sm" variant="primary" onClick={onOpen}>Get started</Button>
        <Button size="sm" variant="ghost" onClick={() => { writeDismissed(); setDismissed(true); }}>Dismiss</Button>
      </div>
    </section>
  );
}
