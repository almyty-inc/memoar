import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Refresh tokens, so a browser sign-in can outlive its one-hour access token.
 *
 * A sign-in is a family of rows. Each refresh retires the row presented
 * (`rotatedAt`) and inserts its successor in the same family. A retired row
 * presented again means the token was copied, and the whole family is revoked.
 * Only a digest of each token is stored.
 *
 * Rows are found by digest before any tenant is known, so the table is not
 * under row-level security, like `auth_sessions` and `device_authorizations`.
 * It carries no session content. A user's rows go with the user.
 */
export class RefreshTokens1700000024000 implements MigrationInterface {
  name = "RefreshTokens1700000024000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE refresh_tokens (
        id uuid PRIMARY KEY,
        "familyId" uuid NOT NULL,
        "userId" uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "tenantId" uuid NOT NULL,
        "tokenHash" text NOT NULL,
        "accessJti" text NOT NULL,
        persistent boolean NOT NULL,
        "issuedAt" timestamptz NOT NULL DEFAULT now(),
        "familyIssuedAt" timestamptz NOT NULL,
        "expiresAt" timestamptz NOT NULL,
        "rotatedAt" timestamptz,
        "revokedAt" timestamptz
      )
    `);
    await queryRunner.query(`CREATE UNIQUE INDEX refresh_tokens_token_hash_idx ON refresh_tokens ("tokenHash")`);
    await queryRunner.query(`CREATE INDEX refresh_tokens_family_idx ON refresh_tokens ("familyId")`);
    await queryRunner.query(`CREATE INDEX refresh_tokens_user_idx ON refresh_tokens ("userId")`);
    await queryRunner.query(`CREATE INDEX refresh_tokens_expires_idx ON refresh_tokens ("expiresAt")`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS refresh_tokens`);
  }
}
