import { ProjectOverrideEntity } from "../../entities.js";
import type { TenantContext } from "../context.js";
import type { ProjectOverrideRecord, ProjectPathRecord, ProjectStore } from "../projects.js";
import { TenantRunner } from "./runner.js";

interface PathRow {
  path: string;
  sessions: number;
  last: Date;
  agents: string[];
  tokens: string;
  branches: string[];
}

/** A token count from `tokenTotals`, or zero when the field is not a number. */
function tokenField(field: string): string {
  return `coalesce(CASE WHEN jsonb_typeof("tokenTotals"->'${field}') = 'number' THEN ("tokenTotals"->>'${field}')::numeric END, 0)`;
}

function overrideRecord(row: ProjectOverrideEntity): ProjectOverrideRecord {
  return {
    key: row.key,
    displayName: row.displayName,
    aliases: row.aliases,
    hidden: row.hidden,
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

export class PostgresProjectStore implements ProjectStore {
  constructor(private readonly runner: TenantRunner) {}

  /** One grouped query over session rows. Turns are never read. */
  async listProjectPaths(context: TenantContext): Promise<ProjectPathRecord[]> {
    return this.runner.inTenant(context, async (manager) => {
      const rows: PathRow[] = await manager.query(
        `SELECT workspace->>'path' AS path,
                count(*)::int AS sessions,
                max("capturedUpdatedAt") AS last,
                array_agg(DISTINCT source->>'tool') FILTER (WHERE source->>'tool' IS NOT NULL) AS agents,
                sum(${tokenField("input")} + ${tokenField("output")})::bigint::text AS tokens,
                coalesce(array_agg(DISTINCT workspace->>'branch') FILTER (WHERE coalesce(workspace->>'branch', '') <> ''), '{}') AS branches
           FROM sessions
          WHERE "tenantId" = $1 AND workspace->>'path' IS NOT NULL
          GROUP BY 1
          ORDER BY 3 DESC, 1`,
        [context.tenantId],
      );
      return rows.map((row) => ({
        path: row.path,
        sessions: row.sessions,
        lastActivityAt: new Date(row.last).toISOString(),
        agents: row.agents ?? [],
        tokenCount: Number(row.tokens),
        branches: row.branches,
      }));
    });
  }

  async listProjectOverrides(context: TenantContext): Promise<ProjectOverrideRecord[]> {
    return this.runner.inTenant(context, async (manager) => {
      const rows = await manager.getRepository(ProjectOverrideEntity).find({
        where: { tenantId: context.tenantId },
        order: { key: "ASC" },
      });
      return rows.map(overrideRecord);
    });
  }

  /*
    The row is claimed before it is read. Inserting an empty one first means
    two first edits of the same project queue on that row's lock, rather than
    both reading nothing and the later write discarding the earlier aliases.
  */
  async updateProjectOverride(
    context: TenantContext,
    key: string,
    change: (current: ProjectOverrideRecord | null) => ProjectOverrideRecord,
  ): Promise<ProjectOverrideRecord> {
    return this.runner.inTenant(context, async (manager) => {
      const inserted: unknown[] = await manager.query(
        `INSERT INTO project_overrides ("tenantId", key) VALUES ($1, $2)
         ON CONFLICT ("tenantId", key) DO NOTHING RETURNING key`,
        [context.tenantId, key],
      );
      const repository = manager.getRepository(ProjectOverrideEntity);
      const existing = inserted.length > 0 ? null : await repository.findOne({
        where: { tenantId: context.tenantId, key },
        lock: { mode: "pessimistic_write" },
      });
      const next = change(existing ? overrideRecord(existing) : null);
      await repository.update({ tenantId: context.tenantId, key }, {
        displayName: next.displayName,
        aliases: next.aliases,
        hidden: next.hidden,
        updatedAt: new Date(next.updatedAt),
      });
      return next;
    });
  }
}
