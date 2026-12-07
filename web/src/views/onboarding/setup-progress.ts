import type { Machine } from '../../lib/types';

/** How far a new account has come, read from what the archive reports. */
export interface SetupProgress {
  /** memoar is on a computer: a machine is registered, approved or not. */
  installed: boolean;
  /** The first machine that checked in, or null while none has. */
  approved: Machine | null;
  /** Sessions in the archive, counted by the server. */
  sessions: number;
  /** Agents found on the approved machines, by label, without repeats. */
  agents: string[];
  /** Every step is done. */
  complete: boolean;
}

export function setupProgress(machines: Machine[], archived: number): SetupProgress {
  // A machine that never checked in is a registration, not a connection.
  const reporting = machines.filter((machine) => machine.status !== 'never_connected');
  const approved = reporting[0] ?? null;
  const captured = machines.reduce(
    (total, machine) => total + machine.sources.reduce((count, source) => count + source.sessionCount, 0),
    0,
  );
  // The server count lags the machine report while the worker files uploads.
  const sessions = Math.max(archived, captured);
  const agents = [...new Set(reporting.flatMap((machine) => machine.sources
    .filter((source) => source.detected === true)
    .map((source) => source.label)))];
  return {
    installed: machines.length > 0,
    approved,
    sessions,
    agents,
    complete: approved !== null && sessions > 0,
  };
}
