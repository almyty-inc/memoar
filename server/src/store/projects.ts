import type { TenantContext } from "./context.js";

/*
  Projects as the web app shows them.

  The server does not decide which paths make one project. It reports each
  workspace path once, with what the sessions under it add up to, and stores
  the person's corrections under keys the client chooses. The client derives
  project keys from paths and applies the corrections.
*/

/** One workspace path, summed over the sessions captured in it. */
export interface ProjectPathRecord {
  path: string;
  sessions: number;
  lastActivityAt: string;
  /** Source tools that captured sessions here, sorted. */
  agents: string[];
  /** Input plus output tokens across those sessions. */
  tokenCount: number;
  /** Distinct non-empty branches, sorted. */
  branches: string[];
}

/** A person's correction to one project: a name, extra paths, or hiding it. */
export interface ProjectOverrideRecord {
  key: string;
  displayName: string | null;
  aliases: string[];
  hidden: boolean;
  updatedAt: string;
}

export interface ProjectOverridePatch {
  /** Null clears the name. Undefined leaves it. */
  displayName?: string | null;
  addAliases?: readonly string[];
  removeAliases?: readonly string[];
  hidden?: boolean;
}

export interface ProjectStore {
  /** Most recent activity first, one grouped query over sessions. */
  listProjectPaths(context: TenantContext): Promise<ProjectPathRecord[]>;
  listProjectOverrides(context: TenantContext): Promise<ProjectOverrideRecord[]>;
  /**
   * Reads the override under `key`, hands it to `change`, and stores what
   * comes back, without another writer in between. When `change` throws,
   * nothing is stored.
   */
  updateProjectOverride(
    context: TenantContext,
    key: string,
    change: (current: ProjectOverrideRecord | null) => ProjectOverrideRecord,
  ): Promise<ProjectOverrideRecord>;
}

/**
 * The override after a patch. Aliases are added, then removed, so an alias
 * named in both lists ends up absent. Order of first addition is kept.
 */
export function applyProjectPatch(
  key: string,
  current: ProjectOverrideRecord | null,
  patch: ProjectOverridePatch,
  now: Date,
): ProjectOverrideRecord {
  const removed = new Set(patch.removeAliases ?? []);
  const aliases = [...new Set([...(current?.aliases ?? []), ...(patch.addAliases ?? [])])]
    .filter((alias) => !removed.has(alias));
  return {
    key,
    displayName: patch.displayName === undefined ? current?.displayName ?? null : patch.displayName,
    aliases,
    hidden: patch.hidden ?? current?.hidden ?? false,
    updatedAt: now.toISOString(),
  };
}
