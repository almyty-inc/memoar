import { SOURCE_LABELS, sourceLabel } from './source-labels';
import type { ConversionJob, Machine } from './types';

export interface ResumeTarget {
  id: string;
  label: string;
  /** The command that opens the session there, when memoar can write it. */
  command?: string;
  /** Whether memoar can write a session this agent opens. */
  supported: boolean;
  /** Whether the chosen machine has this agent. */
  installed: boolean;
}

/**
 * The agents memoar writes sessions for, one per writer in the server's
 * conversion engine. A test reads the engine and holds this list to it, so a
 * new writer shows up here and an agent without one is never offered.
 */
export const WRITABLE_AGENTS: ReadonlyArray<[ConversionJob['target'], string]> = [
  ['claude-code', 'claude -r'],
  ['codex', 'codex resume'],
  ['antigravity-cli', 'agy --conversation'],
];

/** Sources in the label table that are files, not agents. */
const NOT_AGENTS = new Set(['canonical-bundle', 'cass-export', 'chatgpt-export']);

/**
 * Every agent, the writable ones first. Within each group the agents on the
 * chosen machine lead, so the likely choice is at the top.
 */
export function resumeTargets(machine: Machine | undefined): ResumeTarget[] {
  const installed = new Set(machine?.sources.map((source) => source.id) ?? []);
  const writable = new Set<string>(WRITABLE_AGENTS.map(([id]) => id));
  const byInstalled = (left: ResumeTarget, right: ResumeTarget) => Number(right.installed) - Number(left.installed);
  const supported = WRITABLE_AGENTS.map(([id, command]): ResumeTarget => ({
    id, label: sourceLabel(id), command, supported: true, installed: installed.has(id),
  })).sort(byInstalled);
  const upcoming = Object.keys(SOURCE_LABELS)
    .filter((id) => !writable.has(id) && !NOT_AGENTS.has(id))
    .map((id): ResumeTarget => ({ id, label: sourceLabel(id), supported: false, installed: installed.has(id) }))
    .sort((left, right) => byInstalled(left, right) || left.label.localeCompare(right.label));
  return [...supported, ...upcoming];
}

export function isWritable(id: string): id is ConversionJob['target'] {
  return WRITABLE_AGENTS.some(([writable]) => writable === id);
}
