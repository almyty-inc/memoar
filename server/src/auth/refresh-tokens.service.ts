import { Inject, Injectable } from "@nestjs/common";
import { createHash, randomBytes } from "node:crypto";
import { DataSource } from "typeorm";

import { PASSWORD_SCOPES } from "../bootstrap-account.js";
import { uuidV7 } from "../ids.js";

import { MemoryRefreshTokenStore, PostgresRefreshTokenStore, type RefreshRecord, type RefreshTokenStore } from "./refresh-token-store.js";
import { TokenService } from "./tokens.js";
import type { TokenClaims } from "./types.js";

/** How long a browser access token lives. Unchanged: refreshing is what makes it bearable. */
export const ACCESS_TOKEN_SECONDS = 3600;

const HOUR = 3600;
const DAY = 24 * HOUR;

/**
 * How long a refresh token lasts unused, and how old its family may grow.
 *
 * Kept signed in: a month of not opening the app, and three months in all
 * before the password is asked for again. Not kept: one working day, which is
 * also the most a browser session cookie is trusted to mean.
 */
export const REFRESH_LIFETIME = {
  persistent: { idleSeconds: 30 * DAY, familySeconds: 90 * DAY },
  session: { idleSeconds: 12 * HOUR, familySeconds: 12 * HOUR },
} as const;

/**
 * How long a retired token is still answered, with an access token and no
 * successor, instead of being treated as stolen.
 *
 * Two tabs share one cookie and can refresh in the same moment. The slower one
 * presents the token the faster one just retired. Without this window that is
 * indistinguishable from replay and the reader is signed out everywhere for
 * opening a second tab. Its browser already holds the successor, which the
 * faster response set.
 */
export const ROTATION_GRACE_MS = 30_000;

export interface IssuedRefresh {
  token: string;
  expiresAt: Date;
  persistent: boolean;
}

/** An access token, and the refresh token to set beside it when there is a new one. */
export interface BrowserGrant {
  accessToken: string;
  expiresAt: string;
  refresh: IssuedRefresh | null;
}

export interface Subject {
  userId: string;
  tenantId: string;
}

/** Whether the access token a refresh token was minted beside would still count. */
export type LivenessCheck = (claims: TokenClaims) => Promise<boolean>;

function digest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * Refresh tokens for browser sign-ins.
 *
 * A sign-in used to be one access token that lived an hour and was never
 * renewed, so the app asked for the password again every hour. Now a sign-in
 * is a family of refresh tokens. Each use retires the token presented and
 * issues its successor. A retired token presented again outside the grace
 * window means two parties hold the family, and the whole family is revoked.
 *
 * A refresh is refused whenever the access token minted beside the presented
 * one would be refused apart from its expiry. That one rule carries every way a
 * sign-in already ends: signing out, a password change or operator reset (the
 * session cutoff), and a deleted account or revoked identity.
 */
@Injectable()
export class RefreshTokenService {
  private readonly store: RefreshTokenStore;

  constructor(
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(DataSource) dataSource: DataSource | null,
  ) {
    this.store = dataSource ? new PostgresRefreshTokenStore(dataSource) : new MemoryRefreshTokenStore();
  }

  /** Starts a sign-in: an access token and the first refresh token of a new family. */
  async start(subject: Subject, persistent: boolean): Promise<BrowserGrant & { refresh: IssuedRefresh }> {
    const now = new Date();
    return this.issue(subject, { familyId: uuidV7(), familyIssuedAt: now, persistent }, now);
  }

  /**
   * Exchanges a refresh token for a new access token and, usually, a successor.
   * Null when the token is unknown, expired, revoked, reused, or stands for a
   * sign-in that has since ended.
   */
  async rotate(token: string, live: LivenessCheck): Promise<BrowserGrant | null> {
    const now = new Date();
    const claim = await this.store.claim(digest(token), now);
    if (!claim) return null;
    const { record, claimed } = claim;
    if (record.revokedAt !== null || record.expiresAt <= now) return null;
    if (!claimed) {
      const racing = record.rotatedAt !== null && now.valueOf() - record.rotatedAt.valueOf() <= ROTATION_GRACE_MS;
      if (racing && await live(accessClaimsOf(record))) return { ...this.accessToken(record), refresh: null };
      await this.store.revokeFamily(record.familyId, now);
      return null;
    }
    if (!await live(accessClaimsOf(record))) {
      await this.store.revokeFamily(record.familyId, now);
      return null;
    }
    return this.issue(record, record, now);
  }

  /** Ends the sign-in a refresh token belongs to, every token of it. Idempotent. */
  async revoke(token: string): Promise<void> {
    const record = await this.store.find(digest(token));
    if (record) await this.store.revokeFamily(record.familyId, new Date());
  }

  private accessToken(subject: Subject): { accessToken: string; expiresAt: string; jti: string } {
    const issued = this.tokens.issue({ sub: subject.userId, tenantId: subject.tenantId, scopes: PASSWORD_SCOPES, type: "browser" }, ACCESS_TOKEN_SECONDS);
    return { accessToken: issued.token, expiresAt: issued.expiresAt, jti: issued.jti };
  }

  private async issue(
    subject: Subject,
    family: Pick<RefreshRecord, "familyId" | "familyIssuedAt" | "persistent">,
    now: Date,
  ): Promise<BrowserGrant & { refresh: IssuedRefresh }> {
    const { jti, ...access } = this.accessToken(subject);
    const lifetime = family.persistent ? REFRESH_LIFETIME.persistent : REFRESH_LIFETIME.session;
    const expiresAt = new Date(Math.min(
      now.valueOf() + lifetime.idleSeconds * 1000,
      family.familyIssuedAt.valueOf() + lifetime.familySeconds * 1000,
    ));
    const token = randomBytes(32).toString("base64url");
    await this.store.insert({
      id: uuidV7(), familyId: family.familyId, userId: subject.userId, tenantId: subject.tenantId,
      tokenHash: digest(token), accessJti: jti, persistent: family.persistent,
      issuedAt: now, familyIssuedAt: family.familyIssuedAt, expiresAt, rotatedAt: null, revokedAt: null,
    });
    return { ...access, refresh: { token, expiresAt, persistent: family.persistent } };
  }
}

/**
 * The access token minted beside this refresh token, as far as liveness cares:
 * its id (for sign-out) and when it was minted (for the session cutoff).
 */
function accessClaimsOf(record: RefreshRecord): TokenClaims {
  return {
    jti: record.accessJti, sub: record.userId, tenantId: record.tenantId, scopes: PASSWORD_SCOPES, type: "browser",
    iat: record.issuedAt.valueOf() / 1000, exp: Math.floor(record.expiresAt.valueOf() / 1000),
  };
}
