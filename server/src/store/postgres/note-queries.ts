import type { EntityManager } from "typeorm";
import { noteTextSql } from "../../annotations/note-text.js";
import { spanFields } from "../../annotations/source-span.js";
import type { NoteMatch } from "../interfaces.js";
import { likePattern } from "./runner.js";

const NOTE_TEXT = noteTextSql("value");

/**
 * Notes and summaries per session, one grouped statement for a whole page.
 *
 * Every list row says how many notes its session has. Asking per row would be
 * thirty round trips for a page of thirty, so the page asks once. The partial
 * index from migration 1700000031000 covers exactly these rows.
 */
export async function noteCountsFor(manager: EntityManager, tenantId: string, sessionIds: readonly string[]): Promise<Map<string, number>> {
  if (sessionIds.length === 0) return new Map();
  const rows = await manager.query<{ sessionId: string; notes: number }[]>(`
    SELECT "sessionId", count(*)::int AS notes
      FROM annotations
     WHERE "tenantId" = $1 AND "sessionId" = ANY($2::uuid[]) AND kind IN ('note', 'summary')
     GROUP BY "sessionId"
  `, [tenantId, [...new Set(sessionIds)]]);
  return new Map(rows.map((row) => [row.sessionId, Number(row.notes)]));
}

/**
 * Notes and summaries whose text matches, newest first.
 *
 * Full text search for words, and a plain substring match so a query for an
 * identifier or a path that the English parser splits still finds the note it
 * was written in. Notes are few next to turns, so there is no index of their
 * own: the tenant's notes are scanned.
 */
export async function searchNotesFor(manager: EntityManager, tenantId: string, query: string, limit: number): Promise<NoteMatch[]> {
  const trimmed = query.trim();
  if (trimmed === "") return [];
  const rows = await manager.query<{ id: string; sessionId: string; kind: "note" | "summary"; text: string; span: unknown; source: unknown }[]>(`
    SELECT id, "sessionId", kind, ${NOTE_TEXT} AS text, value -> 'span' AS span, value -> 'source' AS source
      FROM annotations
     WHERE "tenantId" = $1 AND kind IN ('note', 'summary')
       AND ${NOTE_TEXT} <> ''
       AND (to_tsvector('english', ${NOTE_TEXT}) @@ websearch_to_tsquery('english', $2) OR ${NOTE_TEXT} ILIKE $3)
     ORDER BY "createdAt" DESC, id DESC
     LIMIT $4
  `, [tenantId, trimmed, likePattern(trimmed), limit]);
  return rows.map((row) => ({
    annotationId: row.id, sessionId: row.sessionId, kind: row.kind, text: row.text,
    ...spanFields({ sessionId: row.sessionId, value: { span: row.span, source: row.source } }),
  }));
}
