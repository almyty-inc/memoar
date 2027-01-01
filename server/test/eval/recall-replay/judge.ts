// Runs the server's own candidate pass over the replay corpus, in memory, so
// the replay judges and supersedes exactly as ingest would.
import { CandidatePass } from "../../../src/recall/candidate-pass.js";
import type { CandidateRecord, Decider } from "../../../src/recall/types.js";
import type { TenantContext } from "../../../src/store/context.js";
import { MemoryRecallStore } from "../../helpers/recall-memory-store.js";
import type { StoredSession } from "./archive.js";
import type { ReplaySpan } from "./corpus.js";

const CONTEXT: TenantContext = { tenantId: "00000000-0000-7000-8000-000000000001", userId: "00000000-0000-7000-8000-000000000001", scopes: ["*"], authType: "dev" };

export interface JudgedCorpus {
  /** Candidate rows by span key, `none` included. */
  byKey: Map<string, CandidateRecord>;
  byId: Map<string, CandidateRecord>;
  msPerSpan: number;
  candidates: number;
  stale: number;
}

export async function judgeCorpus(
  decider: Decider, sessions: readonly StoredSession[], spans: readonly ReplaySpan[], onProgress?: (sessionId: string, judged: number) => void,
): Promise<JudgedCorpus> {
  const store = new MemoryRecallStore();
  const bySession = new Map<string, ReplaySpan[]>();
  for (const span of spans) bySession.set(span.sessionId, [...bySession.get(span.sessionId) ?? [], span]);
  // Runs of 500 spans, as the worker's default bound does, so one supersession
  // step never compares thousands of fresh candidates at once.
  const pass = new CandidatePass(store, decider, { batch: 64, mostSpans: 500 });
  const started = process.hrtime.bigint();
  let judged = 0;
  // Oldest first, as the sessions were captured.
  for (const session of [...sessions].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const own = bySession.get(session.id) ?? [];
    store.spans.set(session.id, own.map((span) => ({
      ordinal: span.ordinal, turnStart: span.turnStart, turnEnd: span.turnEnd, text: span.text, hash: span.key, writtenAt: span.writtenAt,
    })));
    const target = { id: session.id, redactionStatus: session.redactionStatus, workspace: { path: session.workspace, ...(session.branch ? { branch: session.branch } : {}) } };
    let remaining = 1;
    while (remaining > 0) {
      const result = await pass.run(CONTEXT, target);
      judged += result.judged;
      remaining = result.remaining;
      onProgress?.(session.id, judged);
    }
  }
  const elapsed = Number(process.hrtime.bigint() - started) / 1e6;
  const byKey = new Map(store.rows.map((row) => [row.spanHash, row]));
  return {
    byKey,
    byId: new Map(store.rows.map((row) => [row.id, row])),
    msPerSpan: judged ? elapsed / judged : 0,
    candidates: store.rows.filter((row) => row.role !== "none").length,
    stale: store.rows.filter((row) => row.stale).length,
  };
}

/** Whether a candidate was already replaced when the prompt was written. */
export function staleAt(corpus: JudgedCorpus, row: CandidateRecord, at: string): boolean {
  if (!row.stale || !row.staleBy) return false;
  const replacer = corpus.byId.get(row.staleBy);
  return replacer !== undefined && replacer.writtenAt < at;
}
