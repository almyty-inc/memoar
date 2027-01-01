import type { SessionSummary } from './types';

/** `CommitLink` in the contract: a session and a commit it produced. */
export interface CommitLink {
  sessionId: string;
  commitSha: string;
  repository: string | null;
  committedAt: string;
  turnRange: { firstOrdinal: number; lastOrdinal: number } | null;
  files: { path: string; ranges: { startLine: number; endLine: number }[] }[];
  pullRequests: string[];
  origin: 'detected' | 'trace-record' | 'checkpoint';
}

export interface CommitLinkMatch {
  link: CommitLink;
  session: SessionSummary;
}

/** Where the session view reads commit links. */
export interface CommitArchive {
  forSession(sessionId: string): Promise<CommitLink[]>;
  forCommit(commitSha: string): Promise<CommitLinkMatch[]>;
}

export function shortSha(sha: string): string {
  return sha.slice(0, 10);
}

/** `owner/repo` of a remote such as `https://host/owner/repo`. */
export function repositoryName(repository: string | null): string | null {
  if (!repository) return null;
  try {
    return new URL(repository).pathname.replace(/^\/+|\/+$/gu, '') || repository;
  } catch {
    return repository;
  }
}

/** A web page for the commit, when the remote is an https URL. */
export function commitPage(repository: string | null, sha: string): string | null {
  if (!repository?.startsWith('https://')) return null;
  return `${repository.replace(/\/+$/u, '')}/commit/${sha}`;
}

export const originLabels: Record<CommitLink['origin'], string> = {
  detected: 'Found in the transcript',
  'trace-record': 'From an Agent Trace record',
  checkpoint: 'From checkpoint metadata',
};
