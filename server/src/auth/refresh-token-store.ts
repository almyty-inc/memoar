import { DataSource, IsNull, LessThan } from "typeorm";

import { RefreshTokenEntity } from "../entities.js";

/** One refresh token as the service sees it. Mirrors `refresh_tokens`. */
export interface RefreshRecord {
  id: string;
  familyId: string;
  userId: string;
  tenantId: string;
  tokenHash: string;
  accessJti: string;
  persistent: boolean;
  issuedAt: Date;
  familyIssuedAt: Date;
  expiresAt: Date;
  rotatedAt: Date | null;
  revokedAt: Date | null;
}

/** The row a digest names, and whether this call was the one that retired it. */
export interface Claim {
  record: RefreshRecord;
  claimed: boolean;
}

/**
 * Where refresh tokens are kept.
 *
 * `claim` is the one operation that has to be atomic. Two requests presenting
 * the same token must not both be told they retired it, or both would get a
 * successor and the family would fork into two live lines.
 */
export interface RefreshTokenStore {
  insert(record: RefreshRecord): Promise<void>;
  /** Retires the token if it is neither retired nor revoked. Null when no token has this digest. */
  claim(tokenHash: string, at: Date): Promise<Claim | null>;
  find(tokenHash: string): Promise<RefreshRecord | null>;
  revokeFamily(familyId: string, at: Date): Promise<void>;
}

/** Used when there is no database: development, and the HTTP test suite. */
export class MemoryRefreshTokenStore implements RefreshTokenStore {
  private readonly byHash = new Map<string, RefreshRecord>();

  insert(record: RefreshRecord): Promise<void> {
    this.forgetExpired(record.issuedAt);
    this.byHash.set(record.tokenHash, { ...record });
    return Promise.resolve();
  }

  // Synchronous between the read and the write, so nothing can interleave.
  claim(tokenHash: string, at: Date): Promise<Claim | null> {
    const record = this.byHash.get(tokenHash);
    if (!record) return Promise.resolve(null);
    const claimed = record.rotatedAt === null && record.revokedAt === null;
    if (claimed) record.rotatedAt = at;
    return Promise.resolve({ record: { ...record }, claimed });
  }

  find(tokenHash: string): Promise<RefreshRecord | null> {
    const record = this.byHash.get(tokenHash);
    return Promise.resolve(record ? { ...record } : null);
  }

  revokeFamily(familyId: string, at: Date): Promise<void> {
    for (const record of this.byHash.values()) {
      if (record.familyId === familyId && record.revokedAt === null) record.revokedAt = at;
    }
    return Promise.resolve();
  }

  private forgetExpired(now: Date): void {
    for (const [hash, record] of this.byHash) {
      if (record.expiresAt <= now) this.byHash.delete(hash);
    }
  }
}

export class PostgresRefreshTokenStore implements RefreshTokenStore {
  constructor(private readonly dataSource: DataSource) {}

  async insert(record: RefreshRecord): Promise<void> {
    const repository = this.dataSource.getRepository(RefreshTokenEntity);
    await repository.insert(record);
    // A row past its expiry refuses itself, so keeping it proves nothing.
    await repository.delete({ expiresAt: LessThan(record.issuedAt) });
  }

  /**
   * One conditional UPDATE. Postgres re-checks the WHERE clause after waiting
   * on the row lock, so of two requests racing on one token exactly one sees
   * a row affected.
   */
  async claim(tokenHash: string, at: Date): Promise<Claim | null> {
    const repository = this.dataSource.getRepository(RefreshTokenEntity);
    const result = await repository.update({ tokenHash, rotatedAt: IsNull(), revokedAt: IsNull() }, { rotatedAt: at });
    const record = await repository.findOneBy({ tokenHash });
    return record ? { record, claimed: (result.affected ?? 0) > 0 } : null;
  }

  find(tokenHash: string): Promise<RefreshRecord | null> {
    return this.dataSource.getRepository(RefreshTokenEntity).findOneBy({ tokenHash });
  }

  async revokeFamily(familyId: string, at: Date): Promise<void> {
    await this.dataSource.getRepository(RefreshTokenEntity).update({ familyId, revokedAt: IsNull() }, { revokedAt: at });
  }
}
