import { SCOPE_TIERS } from "./scope.js";

/**
 * What this deployment's recall serves. Candidates exist only where the
 * worker has a decider; events and feedback are always served. Whether an
 * account uses any of it is its own `recall.enabled`, off by default.
 */
export function recallCapabilities(env: Record<string, string | undefined> = process.env): Record<string, unknown> {
  const decider = env.MEMOAR_RECALL_DECIDER ?? "disabled";
  const judging = decider !== "disabled";
  return { candidates: judging, events: true, feedback: true, scopes: [...SCOPE_TIERS], deciders: judging ? [decider] : [] };
}
