// Scope tiers in the replay: which spans each tier reaches for a prompt, and
// how the server's escalation packs across them.
import { DEFAULT_SCOPE, escalate, repoKey, SCOPE_TIERS, startTier, tiersToTry, type ScopeSettings, type ScopeTier } from "../../../src/recall/scope.js";
import { poolFor, SAME_SESSION_GAP, seededShuffle, type ReplayPrompt, type ReplaySpan } from "./corpus.js";
import type { PromptScores } from "./score.js";
import { MOST_ITEMS, PACK_BUDGET_TOKENS, packItem } from "./select.js";

export type TierPools = Record<ScopeTier, ReplaySpan[]>;

/**
 * Disjoint pools, so each span belongs to the narrowest tier that reaches it:
 * the workspace, then other workspaces of the same repository, then the rest
 * of the archive. Every pool holds only spans written before the prompt and
 * out of its live context.
 */
export function poolsByTier(prompt: ReplayPrompt, spans: readonly ReplaySpan[]): TierPools {
  const repos = new Map<string, string | null>();
  const repoOf = (workspace: string): string | null => {
    if (!repos.has(workspace)) repos.set(workspace, repoKey({ path: workspace }));
    return repos.get(workspace)!;
  };
  const own = repoOf(prompt.workspace);
  const workspace = startTier(prompt.workspace) === "workspace" ? poolFor(prompt, spans) : [];
  const inWorkspace = new Set(workspace.map((span) => span.key));
  const related: ReplaySpan[] = [];
  const archive: ReplaySpan[] = [];
  for (const span of spans) {
    if (span.writtenAt >= prompt.at || inWorkspace.has(span.key)) continue;
    if (span.sessionId === prompt.sessionId && span.turnEnd > prompt.turn - SAME_SESSION_GAP) continue;
    if (span.workspace === prompt.workspace && startTier(prompt.workspace) === "workspace") continue;
    if (own !== null && repoOf(span.workspace) === own) related.push(span);
    else archive.push(span);
  }
  return { workspace, related, archive };
}

/** The earlier sample, kept for its labels, plus prompts from sessions without a workspace. */
export function tieredSample(prompts: readonly ReplayPrompt[], spans: readonly ReplaySpan[], keep: ReadonlySet<string>, archiveCount: number, minPool: number): ReplayPrompt[] {
  const kept = prompts.filter((prompt) => keep.has(prompt.id));
  const chats: ReplayPrompt[] = [];
  for (const prompt of seededShuffle(prompts.filter((entry) => startTier(entry.workspace) === "archive"), 11)) {
    if (chats.length >= archiveCount) break;
    if (poolsByTier(prompt, spans).archive.length >= minPool) chats.push(prompt);
  }
  return [...kept, ...chats];
}

export interface TieredOutcome {
  promptId: string;
  start: ScopeTier;
  firedTier: ScopeTier | null;
  tried: ScopeTier[];
  items: { key: string; score: number; tokens: number; tier: ScopeTier }[];
}

/** Thresholds stricter as the scope widens, anchored on the workspace threshold. */
export function tierScope(workspaceThreshold: number, step: number): ScopeSettings {
  return {
    ...DEFAULT_SCOPE,
    minScoreByTier: { workspace: workspaceThreshold, related: workspaceThreshold + step, archive: workspaceThreshold + 2 * step },
  };
}

export async function tieredOutcome(promptId: string, start: ScopeTier, byTier: Readonly<Record<ScopeTier, PromptScores | undefined>>, scope: ScopeSettings): Promise<TieredOutcome> {
  const tiers = tiersToTry(scope, start);
  const result = await escalate(tiers, scope, PACK_BUDGET_TOKENS, MOST_ITEMS, (tier) => Promise.resolve((byTier[tier]?.items ?? []).map(packItem)));
  return { promptId, start, firedTier: result.firedTier, tried: result.tried, items: result.items };
}

export { SCOPE_TIERS };
