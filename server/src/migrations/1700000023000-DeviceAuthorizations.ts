import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Device sign-ins for `memoar login` (RFC 8628).
 *
 * The CLI asks for a pair of codes, a signed-in browser approves the short
 * one, and the CLI redeems the long one for a session. The long one is stored
 * only as a hash. A row lives for minutes and is pruned a day after it
 * expires, so the table stays small.
 *
 * `tenantId` is empty until a browser approves the request, and the row is
 * looked up by its codes before any tenant is known, so it is not under
 * row-level security. It carries no session content.
 */
export class DeviceAuthorizations1700000023000 implements MigrationInterface {
  name = "DeviceAuthorizations1700000023000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE device_authorizations (
        id uuid PRIMARY KEY,
        "deviceCodeHash" text NOT NULL,
        "userCode" text NOT NULL,
        "clientName" text NOT NULL,
        status text NOT NULL DEFAULT 'pending'
          CONSTRAINT device_authorizations_status_check CHECK (status IN ('pending', 'approved', 'denied', 'redeemed')),
        "userId" uuid REFERENCES users(id) ON DELETE CASCADE,
        "tenantId" uuid,
        interval integer NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "expiresAt" timestamptz NOT NULL,
        "lastPolledAt" timestamptz,
        "decidedAt" timestamptz
      )
    `);
    await queryRunner.query(`CREATE UNIQUE INDEX device_authorizations_device_code_idx ON device_authorizations ("deviceCodeHash")`);
    await queryRunner.query(`CREATE UNIQUE INDEX device_authorizations_user_code_idx ON device_authorizations ("userCode")`);
    await queryRunner.query(`CREATE INDEX device_authorizations_expires_idx ON device_authorizations ("expiresAt")`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS device_authorizations`);
  }
}
