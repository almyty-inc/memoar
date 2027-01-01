/**
 * The search body, with its truncation stated instead of denied.
 *
 * `searchResponseBody` sends `nextCursor: null` because `/search` ranks and
 * does not page — but on this surface `nextCursor: null` is a sentence, and
 * every other tool here uses it to mean "that was the last of them".
 * `list_sessions` and `get_session` both do. So a model asking
 * `search_sessions` a bare question got ten rows out of four hundred matches
 * and, beside them, an assertion that there were no more: the one shape this
 * tool must never produce, because nothing downstream can notice it is wrong.
 *
 * There is no cursor to offer, so none is claimed. What can be said honestly is
 * how many were asked for and whether the answer filled that bound — a full
 * page means the ranking was cut, and the model is told to narrow or ask for
 * more rather than to conclude it has seen the archive.
 */
export function searchPage(body: Record<string, unknown>, limit: number): Record<string, unknown> {
  const rest = Object.fromEntries(Object.entries(body).filter(([key]) => key !== "nextCursor"));
  const items = Array.isArray(body.items) ? body.items.map(leanItem) : [];
  return { ...rest, items, limit, returned: items.length, truncated: items.length >= limit };
}

/** Summary characters a search row keeps. The highlight is the evidence; the summary only says what the session was. */
const SEARCH_SUMMARY_CHARACTERS = 200;

/**
 * A search row as an agent reads it: the summary cut to its first line or
 * two. Full summaries ran to several paragraphs a row, most of the tokens of
 * a ten-row answer, and `get_session` or `get_excerpt` has them when wanted.
 */
function leanItem(item: unknown): unknown {
  if (!item || typeof item !== "object") return item;
  const row = item as Record<string, unknown>;
  if (typeof row.summary !== "string" || row.summary.length <= SEARCH_SUMMARY_CHARACTERS) return row;
  const cut = row.summary.slice(0, SEARCH_SUMMARY_CHARACTERS);
  const space = cut.lastIndexOf(" ");
  return { ...row, summary: `${(space > SEARCH_SUMMARY_CHARACTERS / 2 ? cut.slice(0, space) : cut).trimEnd()}…` };
}
