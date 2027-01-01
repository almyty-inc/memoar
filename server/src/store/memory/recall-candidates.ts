import { randomUUID } from "node:crypto";
import type { CandidateQuery, CandidateScope, CandidateWithText, JudgmentKey, NewCandidate, PassageSpan, RecallCandidateStore } from "../../recall/store.js";
import type { CandidateRecord } from "../../recall/types.js";
import type { TenantContext } from "../../store/context.js";

/** The candidate store in memory, one tenant: for tests, the replay, and the archive without Postgres. */
export class MemoryRecallStore implements RecallCandidateStore {
  readonly spans = new Map<string, PassageSpan[]>();
  readonly rows: CandidateRecord[] = [];

  sessionSpans(_context: TenantContext, sessionId: string): Promise<PassageSpan[]> {
    return Promise.resolve(this.spans.get(sessionId) ?? []);
  }

  judgedHashes(_context: TenantContext, sessionId: string, key: JudgmentKey): Promise<Set<string>> {
    return Promise.resolve(new Set(this.rows
      .filter((row) => row.sessionId === sessionId && row.modelRevision === key.modelRevision && row.promptHash === key.promptHash)
      .map((row) => row.spanHash)));
  }

  saveJudgments(_context: TenantContext, rows: readonly NewCandidate[]): Promise<CandidateRecord[]> {
    const written: CandidateRecord[] = [];
    for (const row of rows) {
      const exists = this.rows.some((other) => other.sessionId === row.sessionId && other.spanHash === row.spanHash
        && other.modelRevision === row.modelRevision && other.promptHash === row.promptHash);
      if (exists) continue;
      const record: CandidateRecord = { ...row, id: randomUUID(), stale: false, staleBy: null, createdAt: new Date().toISOString() };
      this.rows.push(record);
      written.push(record);
    }
    return Promise.resolve(written);
  }

  pruneSession(_context: TenantContext, sessionId: string, liveHashes: readonly string[], keep?: JudgmentKey): Promise<number> {
    const before = this.rows.length;
    const live = new Set(liveHashes);
    const doomed = (row: CandidateRecord) => row.sessionId === sessionId && (!live.has(row.spanHash)
      || (keep !== undefined && (row.modelRevision !== keep.modelRevision || row.promptHash !== keep.promptHash)));
    this.rows.splice(0, this.rows.length, ...this.rows.filter((row) => !doomed(row)));
    return Promise.resolve(before - this.rows.length);
  }

  candidates(_context: TenantContext, query: CandidateQuery): Promise<CandidateWithText[]> {
    const texts = new Map<string, string>();
    for (const [sessionId, spans] of this.spans) for (const span of spans) texts.set(`${sessionId}|${span.hash}`, span.text);
    const text = (row: CandidateRecord) => texts.get(`${row.sessionId}|${row.spanHash}`);
    return Promise.resolve(this.rows
      .filter((row) => inScope(row, query.scope) && row.role !== "none" && row.writtenAt <= query.before
        && row.writtenAt >= query.after && row.modelRevision === query.modelRevision
        && row.promptHash === query.promptHash && (query.includeStale || !row.stale) && text(row) !== undefined)
      .filter((row) => !query.cursor || row.writtenAt < query.cursor.writtenAt || (row.writtenAt === query.cursor.writtenAt && row.id < query.cursor.id))
      .sort((left, right) => right.writtenAt.localeCompare(left.writtenAt) || right.id.localeCompare(left.id))
      .slice(0, query.limit)
      .map((row) => ({ ...row, text: text(row)! })));
  }

  latestKey(): Promise<JudgmentKey | null> {
    const latest = [...this.rows].sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
    return Promise.resolve(latest ? { mechanism: latest.mechanism, modelRevision: latest.modelRevision, promptHash: latest.promptHash } : null);
  }

  repoKeyFor(_context: TenantContext, workspace: string): Promise<string | null> {
    return Promise.resolve(this.rows.find((row) => row.workspace === workspace && row.repoKey !== null)?.repoKey ?? null);
  }

  markStale(_context: TenantContext, marks: readonly { id: string; staleBy: string }[]): Promise<void> {
    for (const mark of marks) {
      const index = this.rows.findIndex((row) => row.id === mark.id);
      if (index >= 0) this.rows[index] = { ...this.rows[index]!, stale: true, staleBy: mark.staleBy };
    }
    return Promise.resolve();
  }
}

/** The in-memory twin of the Postgres scope filter. */
function inScope(row: CandidateRecord, scope: CandidateScope): boolean {
  if (scope.tier === "workspace") return row.workspace === scope.workspace;
  if (scope.tier === "related") return scope.repoKey !== null && row.repoKey === scope.repoKey;
  return true;
}

/**
 * One memory store per tenant, for the archive without Postgres. Nothing
 * writes candidates there, since the candidate pass needs Postgres, so the
 * recall endpoints answer with empty pages in that mode.
 */
export class TenantMemoryRecallStores {
  private readonly stores = new Map<string, MemoryRecallStore>();

  for(context: TenantContext): MemoryRecallStore {
    let store = this.stores.get(context.tenantId);
    if (!store) this.stores.set(context.tenantId, store = new MemoryRecallStore());
    return store;
  }
}
