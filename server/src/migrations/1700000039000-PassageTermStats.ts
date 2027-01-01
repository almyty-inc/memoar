import type { MigrationInterface, QueryRunner } from "typeorm";

const TENANT = `"tenantId" = nullif(current_setting('memoar.tenant_id', true), '')::uuid`;

/**
 * Term statistics for BM25 ranking of passages: per archive, how many
 * passages hold each lexeme, and how many passages there are and how long.
 *
 * Both tables start empty. The worker builds each archive's snapshot in the
 * background, and until it has, search estimates the same numbers from the
 * passages directly. The term column sorts bytewise ("C"), so the words that
 * begin with a stem are one contiguous range of the primary key.
 */
export class PassageTermStats1700000039000 implements MigrationInterface {
  name = "PassageTermStats1700000039000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE passage_term_stats (
        "tenantId" uuid NOT NULL,
        term text COLLATE "C" NOT NULL,
        df integer NOT NULL,
        PRIMARY KEY ("tenantId", term)
      )
    `);
    await queryRunner.query(`
      CREATE TABLE passage_stats (
        "tenantId" uuid PRIMARY KEY,
        passages integer NOT NULL,
        "averageLength" real NOT NULL,
        "refreshedAt" timestamptz NOT NULL
      )
    `);
    for (const table of ["passage_term_stats", "passage_stats"]) {
      await queryRunner.query(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
      await queryRunner.query(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`);
      await queryRunner.query(`CREATE POLICY ${table}_tenant_policy ON ${table} USING (${TENANT}) WITH CHECK (${TENANT})`);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE passage_stats`);
    await queryRunner.query(`DROP TABLE passage_term_stats`);
  }
}
