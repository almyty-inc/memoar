import type { MigrationInterface, QueryRunner } from "typeorm";

const TENANT = `"tenantId" = nullif(current_setting('memoar.tenant_id', true), '')::uuid`;

/**
 * Recall candidates: one row per passage a decider has judged, so each span
 * is judged once per model revision and question set.
 *
 * A row points at its span by session, turn range and passage content hash.
 * It holds no copy of the text, so the candidate can never drift from the
 * captured turns it cites. Rows judged `none` are kept too: they are what
 * stops a growing transcript from being judged again on every upload.
 *
 * `repoKey` is what the related scope tier compares: a normalized git remote
 * or a repository root. Null for sessions without a workspace.
 *
 * `stale` is set by the supersession pass when a newer candidate replaces or
 * contradicts this one: within the workspace, or within the archive for
 * sessions without one. Only the annotation changes.
 */
export class RecallCandidates1700000038000 implements MigrationInterface {
  name = "RecallCandidates1700000038000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE recall_candidates (
        id uuid PRIMARY KEY,
        "tenantId" uuid NOT NULL,
        "sessionId" uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        "passageOrdinal" integer NOT NULL,
        "turnStart" integer NOT NULL,
        "turnEnd" integer NOT NULL,
        "spanHash" text NOT NULL,
        role text NOT NULL CHECK (role IN ('fact', 'decision', 'constraint', 'preference', 'none')),
        outcome text NOT NULL CHECK (outcome IN ('worked', 'failed', 'abandoned', 'open')),
        "changingFacts" boolean NOT NULL,
        score real NOT NULL CHECK (score >= 0 AND score <= 1),
        mechanism text NOT NULL,
        "modelRevision" text NOT NULL,
        "promptHash" text NOT NULL,
        workspace text NOT NULL,
        "repoKey" text,
        branch text,
        files text[] NOT NULL DEFAULT '{}',
        "writtenAt" timestamptz NOT NULL,
        stale boolean NOT NULL DEFAULT false,
        "staleBy" uuid,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT recall_candidates_judgment UNIQUE ("tenantId", "sessionId", "spanHash", "modelRevision", "promptHash")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX recall_candidates_workspace_idx ON recall_candidates ("tenantId", workspace, "writtenAt" DESC)
       WHERE role <> 'none'
    `);
    await queryRunner.query(`
      CREATE INDEX recall_candidates_repo_idx ON recall_candidates ("tenantId", "repoKey", "writtenAt" DESC)
       WHERE role <> 'none' AND "repoKey" IS NOT NULL
    `);
    await queryRunner.query(`CREATE INDEX recall_candidates_archive_idx ON recall_candidates ("tenantId", "writtenAt" DESC) WHERE role <> 'none'`);
    await queryRunner.query(`CREATE INDEX recall_candidates_session_idx ON recall_candidates ("sessionId")`);
    await queryRunner.query(`ALTER TABLE recall_candidates ENABLE ROW LEVEL SECURITY`);
    await queryRunner.query(`ALTER TABLE recall_candidates FORCE ROW LEVEL SECURITY`);
    await queryRunner.query(`CREATE POLICY recall_candidates_tenant_policy ON recall_candidates USING (${TENANT}) WITH CHECK (${TENANT})`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE recall_candidates`);
  }
}
