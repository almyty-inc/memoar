import { Column, CreateDateColumn, Entity, Index } from "typeorm";

import { IdentifiedEntity } from "./base.js";

/** How a client proves itself at the token endpoint (RFC 7591 token_endpoint_auth_method). */
export type OAuthClientAuthMethod = "none" | "client_secret_post" | "client_secret_basic";

/**
 * An MCP client that registered itself (RFC 7591), such as a claude.ai or
 * ChatGPT connector.
 *
 * Registration is open and unauthenticated, so a row says nothing about any
 * account. Only a digest of the client secret is kept, and only for a
 * confidential client. Not tenant data: no account is involved until a person
 * approves the client on the consent page.
 */
@Entity("oauth_clients")
export class OAuthClientEntity extends IdentifiedEntity {
  @Index({ unique: true })
  @Column("text")
  clientId!: string;

  @Column("text", { nullable: true })
  clientSecretHash!: string | null;

  @Column("text")
  clientName!: string;

  @Column("text", { nullable: true })
  clientUri!: string | null;

  @Column("jsonb")
  redirectUris!: string[];

  @Column("text")
  tokenEndpointAuthMethod!: OAuthClientAuthMethod;

  @Column("jsonb")
  grantTypes!: string[];

  @Column("text")
  scope!: string;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;
}

/** Where one authorization request stands. `redeemed` means its code was exchanged. */
export type OAuthAuthorizationStatus = "pending" | "approved" | "denied" | "redeemed";

/**
 * One authorization request: a client asking a person for access, the
 * consent page answering, and the code that answer produced.
 *
 * Found by its handle (from the consent page) or by the digest of its code
 * (at the token endpoint), before any tenant is known. The code itself is not
 * stored. Holds no session content.
 */
@Entity("oauth_authorizations")
export class OAuthAuthorizationEntity extends IdentifiedEntity {
  @Index({ unique: true })
  @Column("text")
  handle!: string;

  @Column("uuid")
  clientId!: string;

  @Column("text")
  redirectUri!: string;

  @Column("text", { nullable: true })
  state!: string | null;

  @Column("text")
  codeChallenge!: string;

  @Column("jsonb")
  scopes!: string[];

  @Column("text")
  resource!: string;

  @Column("text", { default: "pending" })
  status!: OAuthAuthorizationStatus;

  @Column("uuid", { nullable: true })
  userId!: string | null;

  @Column("uuid", { nullable: true })
  tenantId!: string | null;

  @Index({ unique: true })
  @Column("text", { nullable: true })
  codeHash!: string | null;

  @Column("timestamptz", { nullable: true })
  codeExpiresAt!: Date | null;

  /** The grant the code was exchanged for, so a replayed code can revoke it. */
  @Column("uuid", { nullable: true })
  grantId!: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @Index()
  @Column("timestamptz")
  expiresAt!: Date;

  @Column("timestamptz", { nullable: true })
  decidedAt!: Date | null;
}

/**
 * A connected app: one person's approval of one client, and what it may do.
 *
 * Every access and refresh token the client holds names this row. Revoking it
 * from Settings ends all of them at once. Found by id while a token is checked,
 * before the tenant is known, so it sits outside row-level security.
 */
@Entity("oauth_grants")
export class OAuthGrantEntity extends IdentifiedEntity {
  @Index()
  @Column("uuid")
  clientId!: string;

  @Index()
  @Column("uuid")
  userId!: string;

  @Column("uuid")
  tenantId!: string;

  @Column("jsonb")
  scopes!: string[];

  @Column("text")
  resource!: string;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @Column("timestamptz", { nullable: true })
  lastUsedAt!: Date | null;

  @Column("timestamptz", { nullable: true })
  revokedAt!: Date | null;
}

/**
 * One refresh token of a grant. Each use retires it (`rotatedAt`) and issues
 * a successor. A retired token presented again is reuse, and the grant is
 * revoked. Only a SHA-256 digest of the 32-byte token is kept.
 */
@Entity("oauth_refresh_tokens")
export class OAuthRefreshTokenEntity extends IdentifiedEntity {
  @Index()
  @Column("uuid")
  grantId!: string;

  @Index({ unique: true })
  @Column("text")
  tokenHash!: string;

  @Column("timestamptz")
  issuedAt!: Date;

  @Index()
  @Column("timestamptz")
  expiresAt!: Date;

  @Column("timestamptz", { nullable: true })
  rotatedAt!: Date | null;
}
