/**
 * How far recall reaches, and when it reaches further.
 *
 * Three tiers, narrowest first: the same workspace, related workspaces (the
 * same repository), and the whole archive, web chats included. Each tier has
 * its own minimum score, stricter as the scope widens, and its own share of
 * the token budget. Selection tries the narrowest allowed tier first and
 * widens only while a tier leaves its share unused with nothing else above
 * its threshold. A prompt from a session without a workspace starts at the
 * archive tier.
 */

export const SCOPE_TIERS = ["workspace", "related", "archive"] as const;
export type ScopeTier = (typeof SCOPE_TIERS)[number];

/** The paths a session gets when it has no project. */
export const PLACEHOLDER_WORKSPACES: ReadonlySet<string> = new Set(["/memoar/no-workspace", "/memoar/imports"]);

export interface ScopeSettings {
  /** The widest tier automatic escalation may reach. */
  readonly max: ScopeTier;
  readonly escalate: boolean;
  /** The widest tier an explicit per-request scope may ask for. */
  readonly requestMax: ScopeTier;
  readonly minScoreByTier: Readonly<Record<ScopeTier, number>>;
  readonly budgetShareByTier: Readonly<Record<ScopeTier, number>>;
}

export const DEFAULT_SCOPE: ScopeSettings = {
  max: "archive",
  escalate: true,
  requestMax: "archive",
  minScoreByTier: { workspace: 0.5, related: 0.6, archive: 0.7 },
  budgetShareByTier: { workspace: 0.5, related: 0.3, archive: 0.2 },
};

/** A per-machine or per-workspace override. The most specific match wins. */
export interface ScopeOverride {
  readonly machineId?: string;
  readonly workspace?: string;
  readonly scope: Partial<ScopeSettings>;
}

const rank = (tier: ScopeTier): number => SCOPE_TIERS.indexOf(tier);

export function hasWorkspace(path: string): boolean {
  return !PLACEHOLDER_WORKSPACES.has(path);
}

/** Where selection starts for a prompt written in this workspace. */
export function startTier(workspace: string): ScopeTier {
  return hasWorkspace(workspace) ? "workspace" : "archive";
}

/**
 * The key the related tier compares. A git remote when the session has one,
 * normalized so the ssh and https forms of one repository match. Otherwise
 * the workspace path with a trailing worktree folder removed, so the
 * worktrees of one checkout count as related. Null without a workspace.
 * Collections and tags are not used yet: nothing ties them to a workspace.
 */
export function repoKey(workspace: { path: string; gitRemote?: string | undefined }): string | null {
  const remote = workspace.gitRemote?.trim();
  if (remote) {
    const normalized = remote
      .replace(/^[a-z+]+:\/\//iu, "")
      .replace(/^[^@/]+@/u, "")
      .replace(/^([^/:]+):(?!\d+\/)/u, "$1/")
      .replace(/\.git$/u, "")
      .replace(/\/+$/u, "");
    const [host = "", ...rest] = normalized.split("/");
    return `remote:${[host.toLowerCase(), ...rest].join("/")}`;
  }
  if (!hasWorkspace(workspace.path)) return null;
  return `path:${workspace.path.replace(/[\\/]+$/u, "").replace(/[\\/](?:\.[^\\/]+[\\/])?worktrees[\\/][^\\/]+$/u, "")}`;
}

/** Problems with a scope, empty when it is usable. */
export function scopeProblems(scope: ScopeSettings): string[] {
  const problems: string[] = [];
  let previous = -Infinity;
  for (const tier of SCOPE_TIERS) {
    const score = scope.minScoreByTier[tier];
    const share = scope.budgetShareByTier[tier];
    if (!(score >= 0 && score <= 1)) problems.push(`minScoreByTier.${tier} must be within [0, 1]`);
    if (score < previous) problems.push(`minScoreByTier.${tier} must not be below the narrower tier's`);
    if (!(share >= 0 && share <= 1)) problems.push(`budgetShareByTier.${tier} must be within [0, 1]`);
    previous = score;
  }
  const total = SCOPE_TIERS.reduce((sum, tier) => sum + scope.budgetShareByTier[tier], 0);
  if (total > 1 + 1e-9) problems.push("budgetShareByTier must not add up to more than 1");
  return problems;
}

/** The base scope with the matching overrides applied, least specific first. */
export function resolveScope(base: ScopeSettings, overrides: readonly ScopeOverride[], machineId: string | null, workspace: string): ScopeSettings {
  const specificity = (override: ScopeOverride): number => (override.machineId ? 1 : 0) + (override.workspace ? 2 : 0);
  const matching = overrides
    .filter((override) => (!override.machineId || override.machineId === machineId) && (!override.workspace || override.workspace === workspace))
    .sort((left, right) => specificity(left) - specificity(right));
  return matching.reduce<ScopeSettings>((scope, override) => ({
    ...scope,
    ...override.scope,
    minScoreByTier: { ...scope.minScoreByTier, ...override.scope.minScoreByTier },
    budgetShareByTier: { ...scope.budgetShareByTier, ...override.scope.budgetShareByTier },
  }), base);
}

/**
 * The tiers selection may try, in order. Without escalation only the start
 * tier. An explicit request widens the ceiling up to `requestMax`, never
 * beyond, and never narrows below the start.
 */
export function tiersToTry(scope: ScopeSettings, start: ScopeTier, requested?: ScopeTier): ScopeTier[] {
  const ceiling = requested ? Math.min(rank(requested), rank(scope.requestMax)) : rank(scope.max);
  const last = scope.escalate || requested ? ceiling : Math.min(ceiling, rank(start));
  // A start beyond the ceiling is recall switched off for this prompt, as
  // for a web chat when the tenant keeps recall to workspaces.
  return last < rank(start) ? [] : SCOPE_TIERS.slice(rank(start), last + 1);
}

export interface Scored { readonly score: number; readonly tokens: number }

export interface EscalationResult<T> {
  /** The narrowest tier that contributed an item, or null when recall abstained. */
  readonly firedTier: ScopeTier | null;
  readonly tried: ScopeTier[];
  readonly items: (T & { tier: ScopeTier })[];
}

/**
 * Packs tier by tier. Each tier may use its share of the budget, the shares
 * renormalized over the tiers being tried, plus whatever earlier tiers left.
 * The next tier is tried only while the current one left budget unused and
 * had nothing more above its threshold.
 */
export async function escalate<T extends Scored>(
  tiers: readonly ScopeTier[], scope: ScopeSettings, budget: number, mostItems: number,
  rankTier: (tier: ScopeTier) => Promise<readonly T[]>,
): Promise<EscalationResult<T>> {
  const shares = tiers.reduce((sum, tier) => sum + scope.budgetShareByTier[tier], 0) || 1;
  const items: (T & { tier: ScopeTier })[] = [];
  const tried: ScopeTier[] = [];
  let carry = 0;
  let firedTier: ScopeTier | null = null;
  for (const tier of tiers) {
    tried.push(tier);
    const cap = (scope.budgetShareByTier[tier] / shares) * budget + carry;
    let used = 0;
    let leftAbove = false;
    for (const item of await rankTier(tier)) {
      if (item.score < scope.minScoreByTier[tier]) break;
      if (items.length >= mostItems || used + item.tokens > cap) {
        leftAbove = true;
        continue;
      }
      items.push({ ...item, tier });
      used += item.tokens;
    }
    if (used > 0) firedTier ??= tier;
    carry = cap - used;
    if (leftAbove || items.length >= mostItems) break;
  }
  return { firedTier, tried, items };
}
