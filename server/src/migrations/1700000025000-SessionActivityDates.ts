import type { MigrationInterface, QueryRunner } from "typeorm";
import { withRowSecurityLifted } from "./1700000021000-SourcePathUtf8.js";

/**
 * Dates every session by its turns: started at the first, updated at the last.
 *
 * The ingest seed dated a session with the time its file was captured, and the
 * Claude Code, Codex and Antigravity parsers kept that. The list orders and
 * groups by `capturedUpdatedAt`, so a session was filed under the minute the
 * agent uploaded it: an Antigravity session from Nov 23 and a Claude Code
 * session from Jul 14 both showed as "Today 11:36". Ingest now dates a session
 * from its turns, and this does the same for what is already archived.
 *
 * A Claude Code `summary` line has no timestamp, and its turn was dated with
 * the capture too, so those turns are left out here. A re-parse with
 * claude-code 0.7.0 dates them from their neighbours.
 *
 * The sessions and turns tables FORCE row-level security, which binds the
 * migration role, so it is lifted for this transaction as SourcePathUtf8 does.
 * Not reversible: the capture time it replaces says nothing about the session.
 */
export class SessionActivityDates1700000025000 implements MigrationInterface {
  name = "SessionActivityDates1700000025000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await withRowSecurityLifted(queryRunner, ["sessions", "turns"], async () => {
      await queryRunner.query(`
        UPDATE sessions s SET "capturedCreatedAt" = dated.first, "capturedUpdatedAt" = dated.last
          FROM (SELECT "tenantId", "sessionId", min("capturedAt") AS first, max("capturedAt") AS last
                  FROM turns
                 WHERE ext IS NULL OR ext #>> '{claudeCode,recordType}' IS DISTINCT FROM 'summary'
                 GROUP BY "tenantId", "sessionId") dated
         WHERE s."tenantId" = dated."tenantId" AND s.id = dated."sessionId"
           AND (s."capturedCreatedAt" IS DISTINCT FROM dated.first OR s."capturedUpdatedAt" IS DISTINCT FROM dated.last)`);
    });
  }

  async down(): Promise<void> {
    // Nothing to undo. See the class comment.
  }
}
