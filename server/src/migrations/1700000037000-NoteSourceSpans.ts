import type { MigrationInterface, QueryRunner } from "typeorm";
import { withRowSecurityLifted } from "./1700000021000-SourcePathUtf8.js";

/**
 * Stamps a source span on every stored note and summary.
 *
 * Raw sessions are canonical and notes are derived from them, so each note
 * points at the turns it came from. The stores now stamp `value.span` on
 * write. This gives the notes written before that the same span, resolved the
 * way `resolveSpan` in annotations/source-span.ts resolves it:
 *
 * 1. a note on a block cites the turn that holds the block,
 * 2. a note on a turn cites that turn,
 * 3. a note that carried `source.turnStart` keeps its range, clamped to the
 *    turns the session has,
 * 4. anything else, a session summary among them, cites the whole session.
 *
 * A session without turns has nothing to cite, and its notes are left alone.
 * `updatedAt` is not touched: nobody edited the note. Row-level security is
 * lifted for the transaction as SessionActivityDates does. Reversible by
 * dropping the key, since nothing else writes it yet.
 */
export class NoteSourceSpans1700000037000 implements MigrationInterface {
  name = "NoteSourceSpans1700000037000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await withRowSecurityLifted(queryRunner, ["annotations", "turns", "content_blocks"], async () => {
      await queryRunner.query(`
        WITH bounds AS (
          SELECT "sessionId", min(ordinal) AS first, max(ordinal) AS last FROM turns GROUP BY "sessionId"
        ), resolved AS (
          SELECT a.id, b.first, b.last,
                 (SELECT t.ordinal FROM content_blocks cb JOIN turns t ON t.id = cb."turnId" WHERE cb.id = a."blockId") AS block_turn,
                 (SELECT t.ordinal FROM turns t WHERE t.id = a."turnId") AS turn_ordinal,
                 CASE WHEN jsonb_typeof(a.value #> '{source,turnStart}') = 'number' AND (a.value #>> '{source,turnStart}') ~ '^[0-9]+$'
                      THEN (a.value #>> '{source,turnStart}')::int END AS hint_start,
                 CASE WHEN jsonb_typeof(a.value #> '{source,turnEnd}') = 'number' AND (a.value #>> '{source,turnEnd}') ~ '^[0-9]+$'
                      THEN (a.value #>> '{source,turnEnd}')::int END AS hint_end
            FROM annotations a
            JOIN bounds b ON b."sessionId" = a."sessionId"
           WHERE a.kind IN ('note', 'summary') AND a.value -> 'span' IS NULL
        ), spans AS (
          SELECT id, block_turn,
                 -- GREATEST and LEAST skip nulls, so a missing hint is tested for, not clamped.
                 coalesce(block_turn, turn_ordinal,
                          CASE WHEN hint_start IS NOT NULL THEN least(last, greatest(first, hint_start)) END, first) AS turn_start,
                 coalesce(block_turn, turn_ordinal,
                          CASE WHEN hint_start IS NOT NULL
                               THEN least(last, greatest(first, hint_start, coalesce(hint_end, hint_start))) END, last) AS turn_end
            FROM resolved
        )
        UPDATE annotations a
           SET value = a.value || jsonb_build_object('span',
                 jsonb_build_object('sessionId', a."sessionId", 'turnStart', spans.turn_start, 'turnEnd', spans.turn_end)
                 || CASE WHEN spans.block_turn IS NOT NULL THEN jsonb_build_object('blockId', a."blockId") ELSE '{}'::jsonb END)
          FROM spans
         WHERE spans.id = a.id`);
    });
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await withRowSecurityLifted(queryRunner, ["annotations"], async () => {
      await queryRunner.query(`UPDATE annotations SET value = value - 'span' WHERE kind IN ('note', 'summary') AND value ? 'span'`);
    });
  }
}
