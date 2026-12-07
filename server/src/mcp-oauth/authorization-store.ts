import { DataSource, LessThan } from "typeorm";

import { OAuthAuthorizationEntity, type OAuthAuthorizationStatus } from "../entities.js";

/** One authorization request. Mirrors `oauth_authorizations`. */
export interface OAuthAuthorization {
  id: string;
  handle: string;
  /** The client's row id, not its public client_id. */
  clientId: string;
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  scopes: string[];
  resource: string;
  status: OAuthAuthorizationStatus;
  userId: string | null;
  tenantId: string | null;
  codeHash: string | null;
  codeExpiresAt: Date | null;
  grantId: string | null;
  createdAt: Date;
  expiresAt: Date;
  decidedAt: Date | null;
}

/** What the consent page decided, and who decided it. Approval carries the code digest. */
export type OAuthDecision =
  | { status: "approved"; userId: string; tenantId: string; codeHash: string; codeExpiresAt: Date }
  | { status: "denied"; userId: string; tenantId: string };

export const OAUTH_AUTHORIZATION_STORE = Symbol("OAUTH_AUTHORIZATION_STORE");

export interface OAuthAuthorizationStore {
  insert(record: OAuthAuthorization): Promise<void>;
  findByHandle(handle: string): Promise<OAuthAuthorization | null>;
  findByCodeHash(codeHash: string): Promise<OAuthAuthorization | null>;
  /** Records a decision on a pending, unexpired request. False when there was none to decide. */
  decide(handle: string, decision: OAuthDecision, now: Date): Promise<boolean>;
  /** Spends an approved, unexpired code. False when it was already spent, expired, or never approved. */
  redeem(codeHash: string, now: Date): Promise<boolean>;
  /** Names the grant a redeemed code produced. */
  attachGrant(id: string, grantId: string): Promise<void>;
}

/** How long a finished request is kept, so a replayed code is recognised as a replay. */
const KEPT_AFTER_EXPIRY_MS = 24 * 60 * 60 * 1000;

function redeemable(record: OAuthAuthorization, now: Date): boolean {
  return record.status === "approved" && record.codeExpiresAt !== null && record.codeExpiresAt > now;
}

/** Used when there is no database: development, and the HTTP test suite. */
export class MemoryOAuthAuthorizationStore implements OAuthAuthorizationStore {
  private readonly rows = new Map<string, OAuthAuthorization>();

  insert(record: OAuthAuthorization): Promise<void> {
    for (const [id, row] of this.rows) {
      if (row.expiresAt.valueOf() + KEPT_AFTER_EXPIRY_MS < record.createdAt.valueOf()) this.rows.delete(id);
    }
    this.rows.set(record.id, { ...record });
    return Promise.resolve();
  }

  findByHandle(handle: string): Promise<OAuthAuthorization | null> {
    return Promise.resolve(this.find((row) => row.handle === handle));
  }

  findByCodeHash(codeHash: string): Promise<OAuthAuthorization | null> {
    return Promise.resolve(this.find((row) => row.codeHash === codeHash));
  }

  decide(handle: string, decision: OAuthDecision, now: Date): Promise<boolean> {
    const row = [...this.rows.values()].find((candidate) => candidate.handle === handle);
    if (!row || row.status !== "pending" || row.expiresAt <= now) return Promise.resolve(false);
    Object.assign(row, decision, { decidedAt: now });
    return Promise.resolve(true);
  }

  // Synchronous between the read and the write, so two exchanges cannot both win.
  redeem(codeHash: string, now: Date): Promise<boolean> {
    const row = [...this.rows.values()].find((candidate) => candidate.codeHash === codeHash);
    if (!row || !redeemable(row, now)) return Promise.resolve(false);
    row.status = "redeemed";
    return Promise.resolve(true);
  }

  attachGrant(id: string, grantId: string): Promise<void> {
    const row = this.rows.get(id);
    if (row) row.grantId = grantId;
    return Promise.resolve();
  }

  private find(test: (row: OAuthAuthorization) => boolean): OAuthAuthorization | null {
    const row = [...this.rows.values()].find(test);
    return row ? { ...row } : null;
  }
}

export class PostgresOAuthAuthorizationStore implements OAuthAuthorizationStore {
  constructor(private readonly dataSource: DataSource) {}

  async insert(record: OAuthAuthorization): Promise<void> {
    const repository = this.dataSource.getRepository(OAuthAuthorizationEntity);
    await repository.delete({ expiresAt: LessThan(new Date(record.createdAt.valueOf() - KEPT_AFTER_EXPIRY_MS)) });
    await repository.insert(record);
  }

  findByHandle(handle: string): Promise<OAuthAuthorization | null> {
    return this.dataSource.getRepository(OAuthAuthorizationEntity).findOneBy({ handle });
  }

  findByCodeHash(codeHash: string): Promise<OAuthAuthorization | null> {
    return this.dataSource.getRepository(OAuthAuthorizationEntity).findOneBy({ codeHash });
  }

  async decide(handle: string, decision: OAuthDecision, now: Date): Promise<boolean> {
    // One conditional update, so two tabs answering at once cannot both win.
    const result = await this.dataSource.getRepository(OAuthAuthorizationEntity)
      .createQueryBuilder()
      .update()
      .set({ ...decision, decidedAt: now })
      .where(`handle = :handle AND status = 'pending' AND "expiresAt" > :now`, { handle, now })
      .execute();
    return (result.affected ?? 0) > 0;
  }

  async redeem(codeHash: string, now: Date): Promise<boolean> {
    // Postgres re-checks the WHERE clause after waiting on the row lock, so of
    // two requests racing on one code exactly one sees a row affected.
    const result = await this.dataSource.getRepository(OAuthAuthorizationEntity)
      .createQueryBuilder()
      .update()
      .set({ status: "redeemed" })
      .where(`"codeHash" = :codeHash AND status = 'approved' AND "codeExpiresAt" > :now`, { codeHash, now })
      .execute();
    return (result.affected ?? 0) > 0;
  }

  async attachGrant(id: string, grantId: string): Promise<void> {
    await this.dataSource.getRepository(OAuthAuthorizationEntity).update({ id }, { grantId });
  }
}
