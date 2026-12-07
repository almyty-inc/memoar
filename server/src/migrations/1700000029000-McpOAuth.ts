import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * OAuth 2.1 for the remote MCP endpoint, so claude.ai, ChatGPT and other MCP
 * clients connect with a browser approval instead of a copied API key.
 *
 * Four tables. `oauth_clients` holds self-registered clients (RFC 7591) and
 * belongs to no account. `oauth_authorizations` holds one consent request and
 * the digest of the code it produced. `oauth_grants` is a connected app, which
 * Settings lists and revokes. `oauth_refresh_tokens` holds rotating refresh
 * token digests per grant.
 *
 * Every row is found by a handle, a digest or an id before any tenant is
 * known, so none of these is under row-level security. None holds session
 * content. A user's rows go with the user.
 */
export class McpOAuth1700000029000 implements MigrationInterface {
  name = "McpOAuth1700000029000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE oauth_clients (
        id uuid PRIMARY KEY,
        "clientId" text NOT NULL,
        "clientSecretHash" text,
        "clientName" text NOT NULL,
        "clientUri" text,
        "redirectUris" jsonb NOT NULL,
        "tokenEndpointAuthMethod" text NOT NULL
          CONSTRAINT oauth_clients_auth_method_check CHECK ("tokenEndpointAuthMethod" IN ('none', 'client_secret_post', 'client_secret_basic')),
        "grantTypes" jsonb NOT NULL,
        scope text NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`CREATE UNIQUE INDEX oauth_clients_client_id_idx ON oauth_clients ("clientId")`);

    await queryRunner.query(`
      CREATE TABLE oauth_authorizations (
        id uuid PRIMARY KEY,
        handle text NOT NULL,
        "clientId" uuid NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
        "redirectUri" text NOT NULL,
        state text,
        "codeChallenge" text NOT NULL,
        scopes jsonb NOT NULL,
        resource text NOT NULL,
        status text NOT NULL DEFAULT 'pending'
          CONSTRAINT oauth_authorizations_status_check CHECK (status IN ('pending', 'approved', 'denied', 'redeemed')),
        "userId" uuid REFERENCES users(id) ON DELETE CASCADE,
        "tenantId" uuid,
        "codeHash" text,
        "codeExpiresAt" timestamptz,
        "grantId" uuid,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "expiresAt" timestamptz NOT NULL,
        "decidedAt" timestamptz
      )
    `);
    await queryRunner.query(`CREATE UNIQUE INDEX oauth_authorizations_handle_idx ON oauth_authorizations (handle)`);
    await queryRunner.query(`CREATE UNIQUE INDEX oauth_authorizations_code_idx ON oauth_authorizations ("codeHash")`);
    await queryRunner.query(`CREATE INDEX oauth_authorizations_expires_idx ON oauth_authorizations ("expiresAt")`);

    await queryRunner.query(`
      CREATE TABLE oauth_grants (
        id uuid PRIMARY KEY,
        "clientId" uuid NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
        "userId" uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "tenantId" uuid NOT NULL,
        scopes jsonb NOT NULL,
        resource text NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "lastUsedAt" timestamptz,
        "revokedAt" timestamptz
      )
    `);
    await queryRunner.query(`CREATE INDEX oauth_grants_user_idx ON oauth_grants ("userId")`);
    await queryRunner.query(`CREATE INDEX oauth_grants_client_idx ON oauth_grants ("clientId")`);

    await queryRunner.query(`
      CREATE TABLE oauth_refresh_tokens (
        id uuid PRIMARY KEY,
        "grantId" uuid NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
        "tokenHash" text NOT NULL,
        "issuedAt" timestamptz NOT NULL,
        "expiresAt" timestamptz NOT NULL,
        "rotatedAt" timestamptz
      )
    `);
    await queryRunner.query(`CREATE UNIQUE INDEX oauth_refresh_tokens_hash_idx ON oauth_refresh_tokens ("tokenHash")`);
    await queryRunner.query(`CREATE INDEX oauth_refresh_tokens_grant_idx ON oauth_refresh_tokens ("grantId")`);
    await queryRunner.query(`CREATE INDEX oauth_refresh_tokens_expires_idx ON oauth_refresh_tokens ("expiresAt")`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS oauth_refresh_tokens`);
    await queryRunner.query(`DROP TABLE IF EXISTS oauth_grants`);
    await queryRunner.query(`DROP TABLE IF EXISTS oauth_authorizations`);
    await queryRunner.query(`DROP TABLE IF EXISTS oauth_clients`);
  }
}
