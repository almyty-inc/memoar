import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * A person's corrections to how the web app groups paths into projects.
 *
 * The web app derives a project key from workspace paths. A row here renames
 * that project, adds paths the derivation missed, or hides it. The key is
 * opaque to the server and chosen by the client, so it is bounded but never
 * parsed.
 *
 * The aliases are workspace paths, which is archive content, so the table is
 * under forced row-level security with the same tenant policy as every other
 * tenant table.
 */
export class ProjectOverrides1700000026000 implements MigrationInterface {
  name = "ProjectOverrides1700000026000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE project_overrides (
        "tenantId" uuid NOT NULL,
        key text NOT NULL
          CONSTRAINT project_overrides_key_length CHECK (char_length(key) BETWEEN 1 AND 512),
        "displayName" text,
        aliases text[] NOT NULL DEFAULT '{}',
        hidden boolean NOT NULL DEFAULT false,
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY ("tenantId", key)
      )
    `);
    await queryRunner.query(`ALTER TABLE project_overrides ENABLE ROW LEVEL SECURITY`);
    await queryRunner.query(`ALTER TABLE project_overrides FORCE ROW LEVEL SECURITY`);
    await queryRunner.query(`
      CREATE POLICY project_overrides_tenant_policy ON project_overrides
      USING ("tenantId" = nullif(current_setting('memoar.tenant_id', true), '')::uuid)
      WITH CHECK ("tenantId" = nullif(current_setting('memoar.tenant_id', true), '')::uuid)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE project_overrides`);
  }
}
