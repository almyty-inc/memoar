import type { TenantContext } from "../store/context.js";
import type { ScopeTier } from "./scope.js";

export type RecallVerdict = "useful" | "not_relevant";

export interface RecallEventItem {
  candidateId: string;
  role: string;
  score: number;
  injected: boolean;
  tokens: number;
  tier: ScopeTier;
}

/** What a hook reports for one prompt. The cue travels only as its sha256. */
export interface RecallEventInput {
  machineId: string;
  agent: string;
  workspace: string;
  branch: string | null;
  cueHash: string;
  fired: boolean;
  abstain: string | null;
  firedTier: ScopeTier | null;
  triedTiers: ScopeTier[];
  requestedScope: ScopeTier | null;
  decider: { mechanism: string; modelRevision: string; promptHash: string };
  items: RecallEventItem[];
  injectedTokens: number;
  latencyMs: number;
  cache: { readTokens?: number; writeTokens?: number } | null;
}

export interface RecallEventRecord extends RecallEventInput {
  id: string;
  feedback: RecallVerdict | null;
  feedbackCandidateId: string | null;
  createdAt: string;
}

export interface RecallEventQuery {
  workspace?: string | undefined;
  fired?: boolean | undefined;
  /** Events strictly older than this one, in (createdAt, id) order. */
  after?: { createdAt: string; id: string } | undefined;
  limit: number;
}

export interface RecallEventStore {
  createEvent(context: TenantContext, input: RecallEventInput): Promise<RecallEventRecord>;
  listEvents(context: TenantContext, query: RecallEventQuery): Promise<RecallEventRecord[]>;
  /** False when the tenant has no such event. */
  setFeedback(context: TenantContext, eventId: string, verdict: RecallVerdict, candidateId: string | null): Promise<boolean>;
}

/** Newest first, then by id, the order both stores page in. */
export function newestFirst(left: RecallEventRecord, right: RecallEventRecord): number {
  return right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id);
}
