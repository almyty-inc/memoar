import type { DataSource, EntityManager, ObjectLiteral, SelectQueryBuilder } from "typeorm";
import type { TenantContext } from "../context.js";

/** `%` and `_` are wildcards to ILIKE. A query that contains them means them literally. */
export function likePattern(query: string): string {
  return `%${query.replace(/[\\%_]/gu, (character) => `\\${character}`)}%`;
}

/**
 * The paths a session gets when it has no project: web chats and imports.
 * A workspace filter matches part of a path, so "memoar" matched every web
 * chat through "/memoar/no-workspace". They match only a filter that names
 * them, one starting with "/memoar/".
 */
const PLACEHOLDER_WORKSPACES = "('/memoar/no-workspace', '/memoar/imports')";

/** The condition that a workspace path matches the filter terms at the given parameter. */
export function workspaceMatchSql(column: string, parameter: string, terms: readonly string[]): string {
  const match = `${column} ILIKE ${parameter}`;
  if (terms.some((term) => term.toLowerCase().startsWith("/memoar/"))) return match;
  return `(${match} AND ${column} NOT IN ${PLACEHOLDER_WORKSPACES})`;
}

export class TenantScope {
  static apply<T extends ObjectLiteral>(
    query: SelectQueryBuilder<T>,
    alias: string,
    context: TenantContext,
  ): SelectQueryBuilder<T> {
    return query.andWhere(`${alias}.tenantId = :tenantId`, { tenantId: context.tenantId });
  }
}

/**
 * Runs store operations inside a transaction with the tenant RLS setting
 * applied. Every tenant-scoped Postgres store shares one runner instance.
 */
export class TenantRunner {
  constructor(readonly dataSource: DataSource) {}

  async inTenant<T>(context: TenantContext, operation: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(async (manager) => {
      await manager.query("SELECT set_config('memoar.tenant_id', $1, true)", [context.tenantId]);
      return operation(manager);
    });
  }
}

export function encodeCursor(updatedAt: Date, id: string): string {
  return Buffer.from(`${updatedAt.toISOString()}|${id}`).toString("base64url");
}

export function decodeCursor(value: string): { updatedAt: Date; id: string } | null {
  const [updatedAt, id] = Buffer.from(value, "base64url").toString("utf8").split("|");
  if (!updatedAt || !id) return null;
  const parsed = new Date(updatedAt);
  return Number.isNaN(parsed.valueOf()) ? null : { updatedAt: parsed, id };
}
