import type { TenantContext } from "../archive-store.js";
import type { PublicShareRecord } from "./public-share.records.js";

export const PUBLIC_SHARE_STORE = Symbol("PUBLIC_SHARE_STORE");

export interface PublicShareStore {
  /** Inserts or replaces one share, and its slug lookup. */
  save(context: TenantContext, record: PublicShareRecord): Promise<void>;
  list(context: TenantContext): Promise<PublicShareRecord[]>;
  get(context: TenantContext, id: string): Promise<PublicShareRecord | null>;
  /** The share a public address names, from any tenant. Status and expiry are the caller's to check. */
  findBySlug(slug: string): Promise<PublicShareRecord | null>;
  /** Counts one public read. */
  recordView(record: PublicShareRecord): Promise<void>;
}

/** Used when no database is configured, which is development and tests. */
export class MemoryPublicShareStore implements PublicShareStore {
  private readonly rows = new Map<string, PublicShareRecord>();

  save(context: TenantContext, record: PublicShareRecord): Promise<void> {
    if (record.tenantId !== context.tenantId) throw new Error("public_share_tenant_mismatch");
    this.rows.set(record.id, structuredClone(record));
    return Promise.resolve();
  }

  list(context: TenantContext): Promise<PublicShareRecord[]> {
    return Promise.resolve([...this.rows.values()].filter((row) => row.tenantId === context.tenantId).map((row) => structuredClone(row)));
  }

  get(context: TenantContext, id: string): Promise<PublicShareRecord | null> {
    const row = this.rows.get(id);
    return Promise.resolve(row && row.tenantId === context.tenantId ? structuredClone(row) : null);
  }

  findBySlug(slug: string): Promise<PublicShareRecord | null> {
    const row = [...this.rows.values()].find((candidate) => candidate.slug === slug);
    return Promise.resolve(row ? structuredClone(row) : null);
  }

  recordView(record: PublicShareRecord): Promise<void> {
    const row = this.rows.get(record.id);
    if (row) row.viewCount += 1;
    return Promise.resolve();
  }
}
