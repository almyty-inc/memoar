import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Attachment files kept beside a chat service's conversations.
 *
 * An upload under a `<service>-file` source is stored as bytes with status
 * `stored_attachment` and never parsed. The service's media type and file name
 * arrive in headers and are kept here, so the download can be served with them.
 * Both stay null on every other artifact.
 *
 * The partial index serves the lookup from an attachment block to its file:
 * newest first among one tenant's attachment files of one source.
 */
export class AttachmentFiles1700000032000 implements MigrationInterface {
  name = "AttachmentFiles1700000032000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE raw_artifacts ADD COLUMN IF NOT EXISTS "contentType" text`);
    await queryRunner.query(`ALTER TABLE raw_artifacts ADD COLUMN IF NOT EXISTS "fileName" text`);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_raw_artifacts_attachment_files"
        ON raw_artifacts ("tenantId", source, "capturedAt" DESC)
        WHERE status = 'stored_attachment'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_raw_artifacts_attachment_files"`);
    await queryRunner.query(`ALTER TABLE raw_artifacts DROP COLUMN IF EXISTS "fileName"`);
    await queryRunner.query(`ALTER TABLE raw_artifacts DROP COLUMN IF EXISTS "contentType"`);
  }
}
