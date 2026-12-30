import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * The numbers a session list row shows, kept beside the session.
 *
 * The list used to count every turn and scan every block of each session on
 * the page, on every request. A page of thirty long agent sessions read about
 * 150,000 rows and took eight to twenty-four seconds in production. The save
 * already holds the whole session, so it writes these five numbers once and
 * the list reads one row per session.
 *
 * A separate table and not columns on `sessions`, because the sessions table
 * is generated from the canonical contract and these numbers are not part of
 * it. The backfill uses the same definitions as `headerOf`: the gaps between
 * consecutive turns of at most thirty minutes add up to the active time, and a
 * turn holding a compaction block counts once.
 */
export class SessionListStats1700000033000 implements MigrationInterface {
  name = "SessionListStats1700000033000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE session_list_stats (
        "sessionId" uuid PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        "tenantId" uuid NOT NULL,
        "turnCount" integer NOT NULL,
        "firstTurnAt" timestamptz,
        "lastTurnAt" timestamptz,
        "activeSeconds" integer NOT NULL,
        "compactions" integer NOT NULL
      )
    `);
    await queryRunner.query(`CREATE INDEX session_list_stats_tenant_idx ON session_list_stats ("tenantId")`);
    await queryRunner.query(`ALTER TABLE session_list_stats ENABLE ROW LEVEL SECURITY`);
    await queryRunner.query(`ALTER TABLE session_list_stats FORCE ROW LEVEL SECURITY`);
    await queryRunner.query(`
      CREATE POLICY session_list_stats_tenant_policy ON session_list_stats
      USING ("tenantId" = nullif(current_setting('memoar.tenant_id', true), '')::uuid)
      WITH CHECK ("tenantId" = nullif(current_setting('memoar.tenant_id', true), '')::uuid)
    `);
    await queryRunner.query(`
      INSERT INTO session_list_stats ("sessionId", "tenantId", "turnCount", "firstTurnAt", "lastTurnAt", "activeSeconds", "compactions")
      SELECT s.id, s."tenantId", coalesce(t.turns, 0), t.first, t.last, coalesce(t.active, 0), coalesce(c.compactions, 0)
        FROM sessions s
        LEFT JOIN (
          SELECT "sessionId", count(*)::int AS turns, min(at) AS first, max(at) AS last,
                 round(coalesce(sum(extract(epoch FROM gap)) FILTER (WHERE gap <= interval '30 minutes'), 0))::int AS active
            FROM (SELECT "sessionId", "capturedAt" AS at,
                         "capturedAt" - lag("capturedAt") OVER (PARTITION BY "sessionId" ORDER BY "capturedAt") AS gap
                    FROM turns) dated
           GROUP BY "sessionId"
        ) t ON t."sessionId" = s.id
        LEFT JOIN (
          SELECT "sessionId", count(DISTINCT "turnId")::int AS compactions
            FROM content_blocks
           WHERE kind = 'system' AND name IN ('compact_boundary', 'compaction')
           GROUP BY "sessionId"
        ) c ON c."sessionId" = s.id
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE session_list_stats`);
  }
}
