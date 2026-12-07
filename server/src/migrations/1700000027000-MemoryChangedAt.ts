import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * When a memory file last changed, as opposed to when it was last synced.
 *
 * `capturedAt` on a document moves on every sync, so the web app showed
 * "4 minutes ago" for files nobody had touched in months. A revision now keeps
 * the file's own modification time when the agent sends it, and the document
 * keeps the time its current content first appeared.
 *
 * Existing documents are backfilled from the revision holding their current
 * content, which is the closest record of a change the archive has.
 */
export class MemoryChangedAt1700000027000 implements MigrationInterface {
  name = "MemoryChangedAt1700000027000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE memory_revisions ADD COLUMN IF NOT EXISTS "modifiedAt" timestamptz`);
    await queryRunner.query(`ALTER TABLE memory_documents ADD COLUMN IF NOT EXISTS "changedAt" timestamptz`);
    await queryRunner.query(`
      UPDATE memory_documents AS document
         SET "changedAt" = revision."capturedAt"
        FROM memory_revisions AS revision
       WHERE revision."tenantId" = document."tenantId"
         AND revision."documentId" = document.id
         AND revision."contentHash" = document."contentHash"
         AND document."changedAt" IS NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE memory_documents DROP COLUMN IF EXISTS "changedAt"`);
    await queryRunner.query(`ALTER TABLE memory_revisions DROP COLUMN IF EXISTS "modifiedAt"`);
  }
}
