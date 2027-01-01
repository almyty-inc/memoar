import { DEFAULT_SCOPE, resolveScope, SCOPE_TIERS, scopeProblems, type ScopeOverride, type ScopeSettings, type ScopeTier } from "./scope.js";

export const RECALL_DECIDERS = ["local-encoder", "embedding-threshold", "logit-readout", "remote"] as const;
export type RecallDeciderName = (typeof RECALL_DECIDERS)[number];

export interface RecallOverrideRecord {
  machineId?: string;
  workspace?: string;
  enabled?: boolean;
  budgetTokens?: number;
  scope?: Partial<ScopeSettings>;
}

/** The tenant's `recall` settings block. Off by default. */
export interface RecallSettingsRecord {
  enabled: boolean;
  decider: RecallDeciderName;
  budgetTokens: number;
  teamScope: boolean;
  scope: ScopeSettings;
  overrides: RecallOverrideRecord[];
}

export const DEFAULT_RECALL_SETTINGS: RecallSettingsRecord = {
  enabled: false,
  decider: "local-encoder",
  budgetTokens: 350,
  teamScope: false,
  scope: DEFAULT_SCOPE,
  overrides: [],
};

const isTier = (value: unknown): value is ScopeTier => typeof value === "string" && (SCOPE_TIERS as readonly string[]).includes(value);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isBudget = (value: unknown): boolean => Number.isInteger(value) && (value as number) >= 50 && (value as number) <= 2000;

/** A partial scope from untrusted input: unknown fields are problems, not silently dropped. */
function scopePatch(value: unknown, path: string, problems: string[]): Partial<ScopeSettings> {
  if (value === undefined) return {};
  if (!isObject(value)) return (problems.push(`${path} must be an object`), {});
  const patch: { -readonly [K in keyof ScopeSettings]?: ScopeSettings[K] } = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === "max" || key === "requestMax") {
      if (isTier(entry)) patch[key] = entry;
      else problems.push(`${path}.${key} must be one of ${SCOPE_TIERS.join(", ")}`);
    } else if (key === "escalate") {
      if (typeof entry === "boolean") patch.escalate = entry;
      else problems.push(`${path}.escalate must be a boolean`);
    } else if (key === "minScoreByTier" || key === "budgetShareByTier") {
      const numbers = isObject(entry) ? entry : {};
      if (!SCOPE_TIERS.every((tier) => typeof numbers[tier] === "number") || Object.keys(numbers).length !== SCOPE_TIERS.length) {
        problems.push(`${path}.${key} must give a number for each of ${SCOPE_TIERS.join(", ")}`);
      } else patch[key] = { workspace: numbers.workspace as number, related: numbers.related as number, archive: numbers.archive as number };
    } else problems.push(`${path}.${key} is not a recall scope setting`);
  }
  return patch;
}

function overrideOf(value: unknown, path: string, problems: string[]): RecallOverrideRecord {
  if (!isObject(value)) return (problems.push(`${path} must be an object`), {});
  const override: RecallOverrideRecord = {};
  for (const [key, entry] of Object.entries(value)) {
    if ((key === "machineId" || key === "workspace") && typeof entry === "string" && entry.length > 0) override[key] = entry;
    else if (key === "enabled" && typeof entry === "boolean") override.enabled = entry;
    else if (key === "budgetTokens" && isBudget(entry)) override.budgetTokens = entry as number;
    else if (key === "scope") override.scope = scopePatch(entry, `${path}.scope`, problems);
    else problems.push(`${path}.${key} is not valid`);
  }
  if (!override.machineId && !override.workspace) problems.push(`${path} must name a machineId, a workspace, or both`);
  return override;
}

/** Applies a partial update. `scope` merges field by field, `overrides` replaces the list. */
export function mergeRecallSettings(current: RecallSettingsRecord, update: unknown): { settings: RecallSettingsRecord; problems: string[] } {
  const problems: string[] = [];
  if (update === undefined) return { settings: current, problems };
  if (!isObject(update)) return { settings: current, problems: ["recall must be an object"] };
  const next: RecallSettingsRecord = { ...current, scope: { ...current.scope }, overrides: [...current.overrides] };
  for (const [key, value] of Object.entries(update)) {
    if (key === "enabled" || key === "teamScope") {
      if (typeof value === "boolean") next[key] = value;
      else problems.push(`recall.${key} must be a boolean`);
    } else if (key === "decider") {
      if ((RECALL_DECIDERS as readonly unknown[]).includes(value)) next.decider = value as RecallDeciderName;
      else problems.push(`recall.decider must be one of ${RECALL_DECIDERS.join(", ")}`);
    } else if (key === "budgetTokens") {
      if (isBudget(value)) next.budgetTokens = value as number;
      else problems.push("recall.budgetTokens must be an integer from 50 to 2000");
    } else if (key === "scope") next.scope = { ...next.scope, ...scopePatch(value, "recall.scope", problems) };
    else if (key === "overrides") {
      if (!Array.isArray(value) || value.length > 100) problems.push("recall.overrides must be an array of at most 100");
      else next.overrides = value.map((entry, index) => overrideOf(entry, `recall.overrides[${index}]`, problems));
    } else problems.push(`recall.${key} is not a recall setting`);
  }
  problems.push(...scopeProblems(next.scope).map((problem) => `recall.scope.${problem}`));
  for (const [index, override] of next.overrides.entries()) {
    if (override.scope) problems.push(...scopeProblems({ ...next.scope, ...override.scope }).map((problem) => `recall.overrides[${index}].scope.${problem}`));
  }
  return { settings: next, problems };
}

/** What applies on one machine in one workspace, overrides resolved. */
export function effectiveRecall(settings: RecallSettingsRecord, machineId: string | null, workspace: string): { enabled: boolean; budgetTokens: number; scope: ScopeSettings } {
  const matching = settings.overrides.filter((override) =>
    (!override.machineId || override.machineId === machineId) && (!override.workspace || override.workspace === workspace));
  const specificity = (override: RecallOverrideRecord): number => (override.machineId ? 1 : 0) + (override.workspace ? 2 : 0);
  const ordered = [...matching].sort((left, right) => specificity(left) - specificity(right));
  const scopes: ScopeOverride[] = ordered.map((override) => ({ ...override, scope: override.scope ?? {} }));
  return {
    enabled: ordered.reduce((enabled, override) => override.enabled ?? enabled, settings.enabled),
    budgetTokens: ordered.reduce((budget, override) => override.budgetTokens ?? budget, settings.budgetTokens),
    scope: resolveScope(settings.scope, scopes, machineId, workspace),
  };
}

/** Stored settings read back, with defaults for anything missing or from an older shape. */
export function recallSettingsFrom(stored: unknown): RecallSettingsRecord {
  if (!isObject(stored)) return structuredClone(DEFAULT_RECALL_SETTINGS);
  const { settings } = mergeRecallSettings(structuredClone(DEFAULT_RECALL_SETTINGS), stored);
  return settings;
}
