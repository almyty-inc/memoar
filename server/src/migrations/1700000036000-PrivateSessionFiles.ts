import type { MigrationInterface, QueryRunner } from "typeorm";

// Keep small, explicitly selected files in a separate relation. Session reads
// never fetch the bytes. A deletion or retention sweep removes them atomically.
export class PrivateSessionFiles1700000036000 implements MigrationInterface {
  name = "PrivateSessionFiles1700000036000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE private_session_files (
        "tenantId" uuid NOT NULL,
        "sessionId" uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        "ownerId" uuid NOT NULL,
        id text NOT NULL CHECK (id ~ '^[0-9a-f]{64}$'),
        name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
        kind text NOT NULL CHECK (kind IN ('attachment', 'output')),
        size integer NOT NULL CHECK (size BETWEEN 1 AND 26214400),
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        body bytea NOT NULL CHECK (octet_length(body) = size),
        PRIMARY KEY ("tenantId", "sessionId", "ownerId", id)
      );
      CREATE INDEX private_file_session_idx ON private_session_files ("sessionId");
      ALTER TABLE private_session_files ENABLE ROW LEVEL SECURITY;
      ALTER TABLE private_session_files FORCE ROW LEVEL SECURITY;
      CREATE POLICY private_file_tenant ON private_session_files
        USING ("tenantId" = nullif(current_setting('memoar.tenant_id', true), '')::uuid)
        WITH CHECK ("tenantId" = nullif(current_setting('memoar.tenant_id', true), '')::uuid)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query("DROP TABLE private_session_files");
  }
}
