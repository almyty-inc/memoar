import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Who wrote an annotation.
 *
 * A note written by an agent over MCP could not be told apart from one a
 * person typed, because nothing recorded the credential behind the write. The
 * server now stamps the author from the request's auth context on create.
 *
 * Existing rows keep a null author, which the clients show as an unknown
 * author. Nothing is guessed for them: `value.source = "mcp"` says an agent
 * wrote a note but not which one, and naming the account owner would be wrong
 * for every note an agent left.
 *
 * The partial index serves the note count each list row carries, one grouped
 * query per page over the notes and summaries of the sessions on it.
 */
export class AnnotationAuthor1700000031000 implements MigrationInterface {
  name = "AnnotationAuthor1700000031000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE annotations ADD COLUMN IF NOT EXISTS "authorKind" text`);
    await queryRunner.query(`ALTER TABLE annotations ADD COLUMN IF NOT EXISTS "authorId" text`);
    await queryRunner.query(`ALTER TABLE annotations ADD COLUMN IF NOT EXISTS "authorName" text`);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_annotations_notes_by_session"
        ON annotations ("tenantId", "sessionId")
        WHERE kind IN ('note', 'summary')
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_annotations_notes_by_session"`);
    await queryRunner.query(`ALTER TABLE annotations DROP COLUMN IF EXISTS "authorName"`);
    await queryRunner.query(`ALTER TABLE annotations DROP COLUMN IF EXISTS "authorId"`);
    await queryRunner.query(`ALTER TABLE annotations DROP COLUMN IF EXISTS "authorKind"`);
  }
}
