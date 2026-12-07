import { Column, Entity, Index } from "typeorm";

import { IdentifiedEntity } from "./base.js";

/**
 * One refresh token of a browser sign-in.
 *
 * A sign-in is a family of these: each use retires the token presented and
 * issues its successor under the same `familyId`. Only a SHA-256 digest of the
 * token is kept. The token is 32 random bytes, so the digest needs no salt, and
 * a leaked row is not a credential.
 *
 * `accessJti` names the access token minted beside this refresh token. A
 * refresh is allowed only while that access token would still count apart from
 * its expiry: signed out, cut by a password change, or minted for an identity
 * since revoked, and the family ends with it. See refresh-tokens.service.ts.
 *
 * Not under row-level security. A row is found by its digest before any tenant
 * is known, and it holds no session content.
 */
@Entity("refresh_tokens")
export class RefreshTokenEntity extends IdentifiedEntity {
  @Index()
  @Column("uuid")
  familyId!: string;

  @Index()
  @Column("uuid")
  userId!: string;

  @Column("uuid")
  tenantId!: string;

  @Index({ unique: true })
  @Column("text")
  tokenHash!: string;

  @Column("text")
  accessJti!: string;

  /** Whether the browser was asked to keep the sign-in after it closes. */
  @Column("boolean")
  persistent!: boolean;

  @Column("timestamptz")
  issuedAt!: Date;

  /** When the first token of the family was issued: the family's age is capped from here. */
  @Column("timestamptz")
  familyIssuedAt!: Date;

  @Index()
  @Column("timestamptz")
  expiresAt!: Date;

  /** Set when this token was exchanged for its successor. Presenting it again after that is reuse. */
  @Column("timestamptz", { nullable: true })
  rotatedAt!: Date | null;

  @Column("timestamptz", { nullable: true })
  revokedAt!: Date | null;
}
