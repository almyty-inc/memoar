import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Links between sessions and the git commits they produced.
 *
 * One row per session and commit. It holds ids, repository-relative paths,
 * line numbers, times and review URLs, and the Agent Trace record as sent.
 * Tenant data under forced RLS like every content table. A lookup by commit
 * takes a prefix, so the commit index is a pattern index.
 */
export class CommitLinks1700000040000 implements MigrationInterface {
  name = "CommitLinks1700000040000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE commit_links (
        "tenantId" uuid NOT NULL,
        "sessionId" uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        "commitSha" text NOT NULL CHECK ("commitSha" ~ '^[0-9a-f]{40}$'),
        repository text,
        "committedAt" timestamptz NOT NULL,
        "turnsFrom" timestamptz,
        "turnsTo" timestamptz,
        files jsonb NOT NULL DEFAULT '[]',
        "pullRequests" text[] NOT NULL DEFAULT '{}',
        origin text NOT NULL CHECK (origin IN ('detected', 'trace-record', 'checkpoint')),
        trace jsonb,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY ("tenantId", "sessionId", "commitSha")
      );
      CREATE INDEX commit_links_commit_idx ON commit_links ("tenantId", "commitSha" text_pattern_ops);
      CREATE INDEX commit_links_pull_requests_idx ON commit_links USING gin ("pullRequests");
      CREATE INDEX commit_links_session_idx ON commit_links ("sessionId");
      ALTER TABLE commit_links ENABLE ROW LEVEL SECURITY;
      ALTER TABLE commit_links FORCE ROW LEVEL SECURITY;
      CREATE POLICY commit_links_tenant ON commit_links
        USING ("tenantId" = nullif(current_setting('memoar.tenant_id', true), '')::uuid)
        WITH CHECK ("tenantId" = nullif(current_setting('memoar.tenant_id', true), '')::uuid)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query("DROP TABLE commit_links");
  }
}
