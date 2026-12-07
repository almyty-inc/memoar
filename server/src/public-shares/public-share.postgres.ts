import type { DataSource } from "typeorm";
import type { TenantContext } from "../archive-store.js";
import { PublicShareEntity, PublicShareSlugEntity } from "../entities/public-shares.js";
import { TenantRunner } from "../store/postgres/runner.js";
import type { PublicShareRecord } from "./public-share.records.js";
import type { PublicShareStore } from "./public-share.store.js";

function record(row: PublicShareEntity): PublicShareRecord {
  return {
    id: row.id, tenantId: row.tenantId, sessionId: row.sessionId, slug: row.slug, status: row.status,
    options: row.options, snapshot: row.snapshot, createdAt: row.createdAt.toISOString(),
    publishedAt: row.publishedAt.toISOString(), expiresAt: row.expiresAt?.toISOString() ?? null, viewCount: row.viewCount,
  };
}

/** A tenant context for reading one share as the tenant that owns it. */
const ownerOf = (tenantId: string): TenantContext => ({ tenantId, userId: tenantId, scopes: ["archive:read"], authType: "machine" });

export class PostgresPublicShareStore implements PublicShareStore {
  private readonly runner: TenantRunner;

  constructor(dataSource: DataSource) {
    this.runner = new TenantRunner(dataSource);
  }

  async save(context: TenantContext, share: PublicShareRecord): Promise<void> {
    await this.runner.inTenant(context, async (manager) => {
      await manager.getRepository(PublicShareEntity).save({
        ...share,
        createdAt: new Date(share.createdAt),
        publishedAt: new Date(share.publishedAt),
        expiresAt: share.expiresAt ? new Date(share.expiresAt) : null,
      });
    });
    await this.runner.dataSource.getRepository(PublicShareSlugEntity).save({ id: share.id, slug: share.slug, tenantId: share.tenantId });
  }

  async list(context: TenantContext): Promise<PublicShareRecord[]> {
    return this.runner.inTenant(context, async (manager) =>
      (await manager.getRepository(PublicShareEntity).findBy({ tenantId: context.tenantId })).map(record));
  }

  async get(context: TenantContext, id: string): Promise<PublicShareRecord | null> {
    return this.runner.inTenant(context, async (manager) => {
      const row = await manager.getRepository(PublicShareEntity).findOneBy({ id, tenantId: context.tenantId });
      return row ? record(row) : null;
    });
  }

  async findBySlug(slug: string): Promise<PublicShareRecord | null> {
    const lookup = await this.runner.dataSource.getRepository(PublicShareSlugEntity).findOneBy({ slug });
    return lookup ? this.get(ownerOf(lookup.tenantId), lookup.id) : null;
  }

  async recordView(share: PublicShareRecord): Promise<void> {
    await this.runner.inTenant(ownerOf(share.tenantId), async (manager) => {
      await manager.getRepository(PublicShareEntity).increment({ id: share.id, tenantId: share.tenantId }, "viewCount", 1);
    });
  }
}
