import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * The approximate-nearest-neighbour index for passage vectors of one dimension.
 *
 * The column has no fixed dimension, so a change of embedding model is not a
 * schema change: vectors of the old model stay readable while the backfill
 * replaces them. An index needs one dimension, so it covers the rows of that
 * dimension and casts to it. A provider with another dimension needs a
 * migration that runs this for its dimension. Until then its searches are
 * exact scans, slower but correct.
 */
export function passageVectorIndexSql(dimensions: number): string {
  const size = Math.trunc(dimensions);
  if (!Number.isFinite(size) || size < 1 || size > 16_000) throw new Error(`invalid embedding dimension: ${dimensions}`);
  return `CREATE INDEX IF NOT EXISTS session_passages_embedding_${size}_idx ON session_passages
    USING hnsw ((embedding::vector(${size})) vector_cosine_ops) WHERE "embeddingDims" = ${size}`;
}

const TENANT = `"tenantId" = nullif(current_setting('memoar.tenant_id', true), '')::uuid`;

/**
 * Passages: a session cut into pieces of about 1,500 characters, each indexed
 * for full-text and vector search, so search ranks and quotes the part of a
 * session that matches and not its first megabyte.
 *
 * The table is created empty. Filling it for existing sessions is the worker's
 * passage backfill, in small batches and per session, never one transaction
 * inside a migration: a production archive has hundreds of thousands of
 * passages to build and embed.
 *
 * `passage_terms` is the vocabulary of each archive, for the misspelling
 * fallback: a query word that matches nothing is replaced by the archive's
 * words that look like it.
 */
export class SessionPassages1700000035000 implements MigrationInterface {
  name = "SessionPassages1700000035000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE session_passages (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        "sessionId" uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        "tenantId" uuid NOT NULL,
        ordinal integer NOT NULL,
        "turnStart" integer NOT NULL,
        "turnEnd" integer NOT NULL,
        text text NOT NULL,
        tsv tsvector NOT NULL,
        "contentHash" text NOT NULL,
        "builderVersion" smallint NOT NULL,
        embedding vector,
        "embeddingDims" smallint,
        "embeddingKey" text,
        CONSTRAINT session_passages_session_ordinal UNIQUE ("sessionId", ordinal)
      )
    `);
    await queryRunner.query(`CREATE INDEX session_passages_tenant_idx ON session_passages ("tenantId")`);
    await queryRunner.query(`CREATE INDEX session_passages_tsv_idx ON session_passages USING gin (tsv)`);
    await queryRunner.query(passageVectorIndexSql(Number(process.env.MEMOAR_EMBEDDINGS_DIMENSIONS ?? 768)));
    await queryRunner.query(`
      CREATE TABLE passage_terms (
        "tenantId" uuid NOT NULL,
        term text NOT NULL,
        PRIMARY KEY ("tenantId", term)
      )
    `);
    await queryRunner.query(`CREATE INDEX passage_terms_trgm_idx ON passage_terms USING gin (term gin_trgm_ops)`);
    for (const table of ["session_passages", "passage_terms"]) {
      await queryRunner.query(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
      await queryRunner.query(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`);
      await queryRunner.query(`CREATE POLICY ${table}_tenant_policy ON ${table} USING (${TENANT}) WITH CHECK (${TENANT})`);
    }
    // The trigram test of the misspelling fallback is an index condition only
    // when it is leakproof, as with `@@` in FullTextUnderRls. similarity_op
    // compares two strings and raises no error that depends on them. Ordering
    // by vector distance needs no such mark: an ORDER BY is not a condition.
    await queryRunner.query(`
      DO $$
      BEGIN
        IF (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
          ALTER FUNCTION similarity_op(text, text) LEAKPROOF;
        END IF;
      END $$
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
          ALTER FUNCTION similarity_op(text, text) NOT LEAKPROOF;
        END IF;
      END $$
    `);
    await queryRunner.query(`DROP TABLE passage_terms`);
    await queryRunner.query(`DROP TABLE session_passages`);
  }
}
