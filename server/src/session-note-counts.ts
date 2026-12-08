import type { AnnotationStore, TenantContext } from "./archive-store.js";

/**
 * List rows with how many notes and summaries each session has.
 *
 * One grouped query for the whole page: a list that asked per row would cost a
 * round trip per session, and the count is what lets a reader see from the list
 * which sessions somebody wrote something about.
 */
export async function withNoteCounts(
  store: Pick<AnnotationStore, "noteCounts">,
  context: TenantContext,
  rows: readonly Record<string, unknown>[],
): Promise<Record<string, unknown>[]> {
  const counts = await store.noteCounts(context, rows.map((row) => String(row.id)));
  return rows.map((row) => ({ ...row, noteCount: counts.get(String(row.id)) ?? 0 }));
}
