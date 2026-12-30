import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Lets lexical search use its GIN index under row-level security.
 *
 * Under forced RLS Postgres evaluates a query's own conditions only after the
 * tenant policy, unless the operator is marked leakproof, and an index
 * condition is evaluated before. `@@` is not marked leakproof, so the
 * full-text index could never serve the app role: every search read and
 * decompressed every session's search document, about nine seconds on an
 * archive of 4,000 sessions. With the index it takes about 0.3 seconds.
 *
 * `ts_match_vq` compares a vector with a query and raises no error that
 * depends on the stored text, so marking it leakproof reveals nothing a
 * policy hides. The higher cost tells the planner that matching a document
 * means reading it, which it does not otherwise know: the documents live out
 * of line, and the planner priced a scan of all of them as cheap.
 *
 * Both need a superuser. A self-hosted database whose migration role is not
 * one keeps working as before, only slower, so the migration skips then.
 */
export class FullTextUnderRls1700000034000 implements MigrationInterface {
  name = "FullTextUnderRls1700000034000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
          ALTER FUNCTION ts_match_vq(tsvector, tsquery) LEAKPROOF COST 1000;
        END IF;
      END $$
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
          ALTER FUNCTION ts_match_vq(tsvector, tsquery) NOT LEAKPROOF COST 1;
        END IF;
      END $$
    `);
  }
}
