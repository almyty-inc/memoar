/* eslint-disable @typescript-eslint/require-await -- in-memory store methods intentionally satisfy the asynchronous production port. */
import type { TenantContext } from "../context.js";
import type { ProjectOverrideRecord, ProjectPathRecord, ProjectStore } from "../projects.js";
import { copy, key, type MemoryTables } from "./tables.js";

export class MemoryProjectStore implements ProjectStore {
  constructor(private readonly tables: MemoryTables) {}

  async listProjectPaths(context: TenantContext): Promise<ProjectPathRecord[]> {
    const paths = new Map<string, { sessions: number; last: string; agents: Set<string>; tokens: number; branches: Set<string> }>();
    const prefix = key(context.tenantId, "");
    for (const [entry, session] of this.tables.sessions) {
      if (!entry.startsWith(prefix)) continue;
      const seen = paths.get(session.workspace.path)
        ?? { sessions: 0, last: session.updatedAt, agents: new Set<string>(), tokens: 0, branches: new Set<string>() };
      seen.sessions += 1;
      if (new Date(session.updatedAt) > new Date(seen.last)) seen.last = session.updatedAt;
      seen.agents.add(session.source.tool);
      seen.tokens += session.tokenTotals.input + session.tokenTotals.output;
      if (session.workspace.branch) seen.branches.add(session.workspace.branch);
      paths.set(session.workspace.path, seen);
    }
    return [...paths]
      .map(([path, seen]) => ({
        path,
        sessions: seen.sessions,
        lastActivityAt: new Date(seen.last).toISOString(),
        agents: [...seen.agents].sort(),
        tokenCount: seen.tokens,
        branches: [...seen.branches].sort(),
      }))
      .sort((left, right) => right.lastActivityAt.localeCompare(left.lastActivityAt) || left.path.localeCompare(right.path));
  }

  async listProjectOverrides(context: TenantContext): Promise<ProjectOverrideRecord[]> {
    const prefix = key(context.tenantId, "");
    return [...this.tables.projectOverrides]
      .filter(([entry]) => entry.startsWith(prefix))
      .map(([, record]) => copy(record))
      .sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));
  }

  async updateProjectOverride(
    context: TenantContext,
    projectKey: string,
    change: (current: ProjectOverrideRecord | null) => ProjectOverrideRecord,
  ): Promise<ProjectOverrideRecord> {
    const entry = key(context.tenantId, projectKey);
    const current = this.tables.projectOverrides.get(entry);
    const next = change(current ? copy(current) : null);
    this.tables.projectOverrides.set(entry, copy(next));
    return copy(next);
  }
}
