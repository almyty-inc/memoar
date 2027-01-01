import type { ArchivedSession, TenantContext } from "../context.js";
import {
  turnRangeOf, type CommitLinkInput, type CommitLinkQuery, type CommitLinks, type StoredCommitLink,
} from "../commit-links.js";
import { key } from "./tables.js";

interface Row extends CommitLinkInput {
  tenantId: string;
  sessionId: string;
}

/** The in-memory commit links of the development and test store. */
export class MemoryCommitLinks implements CommitLinks {
  private readonly rows = new Map<string, Row>();

  constructor(private readonly tables: {
    readonly sessions: ReadonlyMap<string, ArchivedSession>;
    readonly sessionIdentities: ReadonlyMap<string, string>;
  }) {}

  resolve(context: TenantContext, tool: string, nativeSessionId: string): Promise<string | null> {
    const sessionId = this.tables.sessionIdentities.get(key(context.tenantId, `${tool}:${nativeSessionId}`));
    const session = sessionId ? this.tables.sessions.get(key(context.tenantId, sessionId)) : undefined;
    if (!session || (context.machineId && session.source.machineId !== context.machineId)) return Promise.resolve(null);
    return Promise.resolve(session.id);
  }

  put(context: TenantContext, sessionId: string, link: CommitLinkInput): Promise<void> {
    this.rows.set([context.tenantId, sessionId, link.commitSha].join(":"), { ...link, tenantId: context.tenantId, sessionId });
    return Promise.resolve();
  }

  forSession(context: TenantContext, sessionId: string): Promise<StoredCommitLink[]> {
    const rows = this.live(context).filter((row) => row.sessionId === sessionId)
      .sort((left, right) => left.committedAt.valueOf() - right.committedAt.valueOf());
    return Promise.resolve(rows.map((row) => this.view(row)));
  }

  find(context: TenantContext, query: CommitLinkQuery): Promise<StoredCommitLink[]> {
    const commit = query.commit?.toLowerCase();
    const rows = this.live(context)
      .filter((row) => !commit || row.commitSha.startsWith(commit))
      .filter((row) => !query.pr || row.pullRequests.includes(query.pr))
      .filter((row) => !query.repository || row.repository === query.repository)
      .sort((left, right) => right.committedAt.valueOf() - left.committedAt.valueOf())
      .slice(0, query.limit);
    return Promise.resolve(rows.map((row) => this.view(row)));
  }

  /** The tenant's rows whose session is still there. */
  private live(context: TenantContext): Row[] {
    return [...this.rows.values()].filter((row) => row.tenantId === context.tenantId
      && this.tables.sessions.has(key(context.tenantId, row.sessionId)));
  }

  private view(row: Row): StoredCommitLink {
    const turns = this.tables.sessions.get(key(row.tenantId, row.sessionId))?.turns ?? [];
    return {
      sessionId: row.sessionId,
      commitSha: row.commitSha,
      repository: row.repository,
      committedAt: row.committedAt.toISOString(),
      turnRange: turnRangeOf(turns, row.turnsFrom, row.turnsTo),
      files: row.files,
      pullRequests: row.pullRequests,
      origin: row.origin,
      ...(row.trace ? { trace: row.trace } : {}),
    };
  }
}
