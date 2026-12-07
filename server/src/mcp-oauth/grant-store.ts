/** A connected app. Mirrors `oauth_grants`. */
export interface OAuthGrant {
  id: string;
  /** The client's row id. */
  clientId: string;
  userId: string;
  tenantId: string;
  scopes: string[];
  resource: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

/** One refresh token. Mirrors `oauth_refresh_tokens`. */
export interface OAuthRefreshToken {
  id: string;
  grantId: string;
  tokenHash: string;
  issuedAt: Date;
  expiresAt: Date;
  rotatedAt: Date | null;
}

/** The row a digest names, and whether this call was the one that retired it. */
export interface RefreshClaim {
  record: OAuthRefreshToken;
  claimed: boolean;
}

export const OAUTH_GRANT_STORE = Symbol("OAUTH_GRANT_STORE");

/**
 * Connected apps and their refresh tokens.
 *
 * `claimRefresh` is the operation that has to be atomic: two requests
 * presenting one refresh token must not both be told they retired it.
 */
export interface OAuthGrantStore {
  insertGrant(grant: OAuthGrant): Promise<void>;
  findGrant(id: string): Promise<OAuthGrant | null>;
  /** Live grants of one person in one tenant, newest first. */
  listLive(userId: string, tenantId: string): Promise<OAuthGrant[]>;
  /** Revokes a live grant. Owner-scoped when an owner is named. False when nothing was revoked. */
  revokeGrant(id: string, at: Date, owner?: { userId: string; tenantId: string }): Promise<boolean>;
  /** Records use, at most once a minute per grant so a busy client is not a write per call. */
  touchGrant(id: string, at: Date): Promise<void>;
  insertRefresh(record: OAuthRefreshToken): Promise<void>;
  findRefresh(tokenHash: string): Promise<OAuthRefreshToken | null>;
  claimRefresh(tokenHash: string, at: Date): Promise<RefreshClaim | null>;
}

/** How stale `lastUsedAt` may be before a use writes it again. */
export const TOUCH_INTERVAL_MS = 60_000;

function ownedBy(grant: OAuthGrant, owner?: { userId: string; tenantId: string }): boolean {
  return !owner || (grant.userId === owner.userId && grant.tenantId === owner.tenantId);
}

/** Used when there is no database: development, and the HTTP test suite. */
export class MemoryOAuthGrantStore implements OAuthGrantStore {
  private readonly grants = new Map<string, OAuthGrant>();
  private readonly refreshTokens = new Map<string, OAuthRefreshToken>();

  insertGrant(grant: OAuthGrant): Promise<void> {
    this.grants.set(grant.id, { ...grant });
    return Promise.resolve();
  }

  findGrant(id: string): Promise<OAuthGrant | null> {
    const grant = this.grants.get(id);
    return Promise.resolve(grant ? { ...grant } : null);
  }

  listLive(userId: string, tenantId: string): Promise<OAuthGrant[]> {
    return Promise.resolve([...this.grants.values()]
      .filter((grant) => grant.revokedAt === null && grant.userId === userId && grant.tenantId === tenantId)
      .sort((left, right) => right.createdAt.valueOf() - left.createdAt.valueOf())
      .map((grant) => ({ ...grant })));
  }

  revokeGrant(id: string, at: Date, owner?: { userId: string; tenantId: string }): Promise<boolean> {
    const grant = this.grants.get(id);
    if (!grant || grant.revokedAt !== null || !ownedBy(grant, owner)) return Promise.resolve(false);
    grant.revokedAt = at;
    return Promise.resolve(true);
  }

  touchGrant(id: string, at: Date): Promise<void> {
    const grant = this.grants.get(id);
    if (grant && (grant.lastUsedAt === null || at.valueOf() - grant.lastUsedAt.valueOf() >= TOUCH_INTERVAL_MS)) {
      grant.lastUsedAt = at;
    }
    return Promise.resolve();
  }

  insertRefresh(record: OAuthRefreshToken): Promise<void> {
    for (const [hash, row] of this.refreshTokens) {
      if (row.expiresAt <= record.issuedAt) this.refreshTokens.delete(hash);
    }
    this.refreshTokens.set(record.tokenHash, { ...record });
    return Promise.resolve();
  }

  findRefresh(tokenHash: string): Promise<OAuthRefreshToken | null> {
    const record = this.refreshTokens.get(tokenHash);
    return Promise.resolve(record ? { ...record } : null);
  }

  // Synchronous between the read and the write, so nothing can interleave.
  claimRefresh(tokenHash: string, at: Date): Promise<RefreshClaim | null> {
    const record = this.refreshTokens.get(tokenHash);
    if (!record) return Promise.resolve(null);
    const claimed = record.rotatedAt === null;
    if (claimed) record.rotatedAt = at;
    return Promise.resolve({ record: { ...record }, claimed });
  }
}
