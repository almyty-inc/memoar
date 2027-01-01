import type { DataSource } from "typeorm";
import type { EmbeddingProvider } from "../search/embeddings.js";
import { PostgresRecallCandidateStore } from "../store/postgres/recall-candidates.js";
import { TenantRunner } from "../store/postgres/runner.js";
import { CANDIDATE_PASS_DEFAULTS, CandidatePass } from "./candidate-pass.js";
import { deciderFromEnv } from "./decider-from-env.js";

type Env = Record<string, string | undefined>;

/**
 * The ingest worker's candidate pass, or null when MEMOAR_RECALL_DECIDER is
 * unset or the archive is not on Postgres. MEMOAR_RECALL_MOST_SPANS bounds
 * the spans one ingest judges (default 500), so a large session never holds
 * a worker for long. The rest is judged by the next upload or reprocessing.
 */
export function candidatePassFromEnv(
  dataSource: DataSource | null | undefined,
  embeddings: EmbeddingProvider | null,
  env: Env = process.env,
): CandidatePass | null {
  if (!dataSource) return null;
  const decider = deciderFromEnv(env, embeddings);
  if (!decider) return null;
  const mostSpans = Number(env.MEMOAR_RECALL_MOST_SPANS ?? 500);
  if (!Number.isInteger(mostSpans) || mostSpans < 1) throw new Error("MEMOAR_RECALL_MOST_SPANS must be a positive integer");
  const store = new PostgresRecallCandidateStore(new TenantRunner(dataSource));
  return new CandidatePass(store, decider, { ...CANDIDATE_PASS_DEFAULTS, mostSpans });
}
