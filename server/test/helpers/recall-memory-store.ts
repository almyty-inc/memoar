import { randomUUID } from "node:crypto";
import type { CandidateQuery, CandidateScope, CandidateWithText, JudgmentKey, NewCandidate, PassageSpan, RecallCandidateStore } from "../../src/recall/store.js";
import type { CandidateRecord } from "../../src/recall/types.js";
import type { TenantContext } from "../../src/store/context.js";

/** The candidate store in memory, one tenant, for the pass's unit tests. */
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
      const record: CandidateRecord = { ...row, id: randomUUID(), stale: false, staleBy: null };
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
      .sort((left, right) => right.writtenAt.localeCompare(left.writtenAt))
      .slice(0, query.limit)
      .map((row) => ({ ...row, text: text(row)! })));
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

/** A span with a hash derived from its text. */
export function span(ordinal: number, text: string, writtenAt: string): PassageSpan {
  return { ordinal, turnStart: ordinal, turnEnd: ordinal, text, hash: `h:${text}`, writtenAt };
}
