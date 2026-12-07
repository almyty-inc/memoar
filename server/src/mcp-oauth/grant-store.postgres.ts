import { DataSource, IsNull, LessThan } from "typeorm";

import { OAuthGrantEntity, OAuthRefreshTokenEntity } from "../entities.js";
import { TOUCH_INTERVAL_MS, type OAuthGrant, type OAuthGrantStore, type OAuthRefreshToken, type RefreshClaim } from "./grant-store.js";

export class PostgresOAuthGrantStore implements OAuthGrantStore {
  constructor(private readonly dataSource: DataSource) {}

  async insertGrant(grant: OAuthGrant): Promise<void> {
    await this.dataSource.getRepository(OAuthGrantEntity).insert(grant);
  }

  findGrant(id: string): Promise<OAuthGrant | null> {
    return this.dataSource.getRepository(OAuthGrantEntity).findOneBy({ id });
  }

  listLive(userId: string, tenantId: string): Promise<OAuthGrant[]> {
    return this.dataSource.getRepository(OAuthGrantEntity).find({
      where: { userId, tenantId, revokedAt: IsNull() },
      order: { createdAt: "DESC" },
    });
  }

  async revokeGrant(id: string, at: Date, owner?: { userId: string; tenantId: string }): Promise<boolean> {
    const result = await this.dataSource.getRepository(OAuthGrantEntity).update(
      { id, revokedAt: IsNull(), ...(owner ?? {}) },
      { revokedAt: at },
    );
    return (result.affected ?? 0) > 0;
  }

  async touchGrant(id: string, at: Date): Promise<void> {
    await this.dataSource.getRepository(OAuthGrantEntity)
      .createQueryBuilder()
      .update()
      .set({ lastUsedAt: at })
      .where(`id = :id AND ("lastUsedAt" IS NULL OR "lastUsedAt" < :stale)`, { id, stale: new Date(at.valueOf() - TOUCH_INTERVAL_MS) })
      .execute();
  }

  async insertRefresh(record: OAuthRefreshToken): Promise<void> {
    const repository = this.dataSource.getRepository(OAuthRefreshTokenEntity);
    await repository.insert(record);
    // A row past its expiry refuses itself, so keeping it proves nothing.
    await repository.delete({ expiresAt: LessThan(record.issuedAt) });
  }

  findRefresh(tokenHash: string): Promise<OAuthRefreshToken | null> {
    return this.dataSource.getRepository(OAuthRefreshTokenEntity).findOneBy({ tokenHash });
  }

  /**
   * One conditional UPDATE. Postgres re-checks the WHERE clause after waiting
   * on the row lock, so of two requests racing on one token exactly one sees
   * a row affected.
   */
  async claimRefresh(tokenHash: string, at: Date): Promise<RefreshClaim | null> {
    const repository = this.dataSource.getRepository(OAuthRefreshTokenEntity);
    const result = await repository.update({ tokenHash, rotatedAt: IsNull() }, { rotatedAt: at });
    const record = await repository.findOneBy({ tokenHash });
    return record ? { record, claimed: (result.affected ?? 0) > 0 } : null;
  }
}
