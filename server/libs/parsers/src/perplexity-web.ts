import type { ContentBlock, Session, Turn } from "../../canonical/src/generated.js";
import { arrayValue, epochToIso, incrementUuid, isRecord, mapParent, stringValue, turnId, withModelAndTokens } from "./common.js";
import type { ParseRequest, ParseResult, VersionedParser } from "./types.js";
import { parserVersion } from "./versions.js";
import { webDocument } from "./web-document.js";

/**
 * A perplexity.ai thread as account sync fetched it.
 *
 * The desktop app reads `/rest/thread/<uuid>?with_schematized_response=true`
 * inside the person's own signed-in web view, the way open-source exporters
 * do (clappingmonkey/Deplexity `internal/api/threads.go` and `types.go`,
 * byteowlz/hstry `extension/providers/perplexity.js`). A thread is a list of
 * `entries`, each one question (`query_str`) and its answer. The answer sits
 * in `blocks`: a `markdown_block` for the text and a `web_result_block` for
 * the sources, among others. Without schematized blocks it sits in `text`, a
 * JSON list of steps whose `FINAL` step holds the answer as JSON again
 * (RobertBiehl/convos `src/ai_convos/cli.py`). Every block nobody mapped keeps
 * all of its data.
 */

/** Block ids sit in a range of their own, clear of the session and turn ids. */
const BLOCK_ID_BASE = 0x2000000;

function isoOr(value: unknown, fallback: string): string {
  if (typeof value === "number") return epochToIso(value > 1e14 ? value / 1000 : value, fallback);
  if (typeof value !== "string") return fallback;
  // The site writes naive UTC stamps: "2026-05-01T12:34:56.123456".
  const zoned = /[zZ]|[+-]\d{2}:?\d{2}$/u.test(value) ? value : `${value}Z`;
  const date = new Date(zoned);
  return Number.isNaN(date.valueOf()) ? fallback : date.toISOString();
}

function parsedJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

/** The answer of an entry without schematized blocks: its `FINAL` step. */
function finalAnswer(entry: Record<string, unknown>): { answer: string | null; web: unknown[] } {
  const steps = arrayValue(parsedJson(entry.text)) ?? [];
  const final = steps.filter(isRecord).find((step) => step.step_type === "FINAL");
  const content = final && isRecord(final.content) ? final.content : null;
  const inner = content ? parsedJson(content.answer) : null;
  if (!isRecord(inner)) return { answer: typeof inner === "string" ? inner : null, web: [] };
  return { answer: stringValue(inner, "answer"), web: arrayValue(inner.web_results) ?? [] };
}

function webText(results: unknown[]): string {
  return results
    .filter(isRecord)
    .map((result) => [stringValue(result, "name"), stringValue(result, "url"), stringValue(result, "snippet")].filter((word): word is string => !!word).join("\n"))
    .filter((text) => text.length > 0)
    .join("\n\n");
}

function answerBlocks(entry: Record<string, unknown>, mint: () => string): ContentBlock[] {
  const blocks = (arrayValue(entry.blocks) ?? []).filter(isRecord);
  const out: ContentBlock[] = [];
  if (blocks.length === 0) {
    const { answer, web } = finalAnswer(entry);
    if (answer) out.push({ id: mint(), kind: "text", text: answer });
    if (web.length > 0) out.push({ id: mint(), kind: "tool_result", name: "web_results", text: webText(web), data: { web_results: web } });
    return out;
  }
  const markdown = blocks.filter((block) => isRecord(block.markdown_block));
  // Deplexity prefers the markdown rendering of the answer, then plain `ask_text`.
  const chosen = markdown.find((block) => block.intended_usage === "ask_text_0_markdown")
    ?? markdown.find((block) => block.intended_usage === "ask_text")
    ?? markdown[0];
  for (const block of blocks) {
    const usage = stringValue(block, "intended_usage") ?? "block";
    if (isRecord(block.markdown_block)) {
      const answer = stringValue(block.markdown_block, "answer")
        ?? (arrayValue(block.markdown_block.chunks) ?? []).filter((chunk): chunk is string => typeof chunk === "string").join("");
      if (block === chosen && answer) out.push({ id: mint(), kind: "text", text: answer });
      // Another rendering of the same answer: kept whole, never shown twice.
      else if (block !== chosen) out.push({ id: mint(), kind: "tool_result", name: usage, data: block });
      continue;
    }
    if (isRecord(block.web_result_block)) {
      const results = arrayValue(block.web_result_block.web_results) ?? [];
      out.push({ id: mint(), kind: "tool_result", name: "web_results", text: webText(results), data: block.web_result_block });
      continue;
    }
    out.push({ id: mint(), kind: "tool_result", name: usage, data: block });
  }
  return out;
}

/** What the person attached: links or file records, in a shape no source pins down. */
function attachmentBlocks(entry: Record<string, unknown>, mint: () => string): ContentBlock[] {
  return (arrayValue(entry.attachments) ?? []).flatMap((item): ContentBlock[] => {
    if (typeof item === "string") {
      const name = decodeURIComponent(item.split("?")[0]!.split("/").pop() ?? "") || "attachment";
      return [{ id: mint(), kind: "attachment", name, data: { url: item } }];
    }
    if (!isRecord(item)) return [];
    const name = stringValue(item, "name") ?? stringValue(item, "file_name") ?? "attachment";
    return [{ id: mint(), kind: "attachment", name, data: item }];
  });
}

function entryCreated(entry: Record<string, unknown>, fallback: string): string {
  return isoOr(entry.entry_created_datetime ?? entry.created_us ?? entry.updated_datetime ?? entry.entry_updated_datetime, fallback);
}

export class PerplexityWebParser implements VersionedParser {
  readonly source = "perplexity-web";
  readonly versions = ["2026-12"] as const;

  parse(request: ParseRequest): ParseResult {
    const document = webDocument(request.raw, this.source);
    if (document.kind === "unknown") return document;
    const thread = document.value;
    const listed = arrayValue(thread.entries);
    if (!listed) {
      return { kind: "unknown", diagnostic: "perplexity-web has no `entries`: the thread shape changed", raw: request.raw };
    }
    const session = this.toSession(thread, listed.filter(isRecord), request);
    if (!session) return { kind: "empty", parser: parserVersion(this.source), diagnostic: "perplexity-web thread holds no entry" };
    return { kind: "parsed", parser: parserVersion(this.source), sessions: [session] };
  }

  private toSession(thread: Record<string, unknown>, entries: Record<string, unknown>[], request: ParseRequest): Session | null {
    const seed = request.seed;
    let blockOrdinal = 0;
    const mint = () => incrementUuid(seed.id, BLOCK_ID_BASE + (blockOrdinal += 1));
    const turns: Turn[] = [];
    let parent: string | null = null;
    for (const [index, entry] of entries.entries()) {
      const nativeId = stringValue(entry, "uuid") ?? stringValue(entry, "backend_uuid") ?? `entry-${index}`;
      const createdAt = entryCreated(entry, seed.createdAt);
      const model = stringValue(entry, "display_model") ?? undefined;
      const question = stringValue(entry, "query_str");
      const asked = [
        ...(question ? [{ id: mint(), kind: "text" as const, text: question }] : []),
        ...attachmentBlocks(entry, mint),
      ];
      if (asked.length > 0) {
        const id = turnId(`${nativeId}:query`, seed.id);
        turns.push({ id, ordinal: turns.length, parentId: mapParent(parent, seed.id), role: "user", createdAt, blocks: asked });
        parent = `${nativeId}:query`;
      }
      const answer = answerBlocks(entry, mint);
      if (answer.length === 0) continue;
      const related = (arrayValue(entry.related_queries) ?? []).filter((query): query is string => typeof query === "string");
      const ext = {
        ...(stringValue(entry, "mode") ? { mode: entry.mode } : {}),
        ...(stringValue(entry, "search_focus") ? { searchFocus: entry.search_focus } : {}),
        ...(related.length > 0 ? { relatedQueries: related } : {}),
      };
      turns.push(withModelAndTokens({
        id: turnId(nativeId, seed.id),
        ordinal: turns.length,
        parentId: mapParent(parent, seed.id),
        role: "assistant",
        createdAt: isoOr(entry.entry_updated_datetime ?? entry.updated_datetime, createdAt),
        blocks: answer,
        ...(Object.keys(ext).length > 0 ? { ext } : {}),
        // The site records no usage, so the count stays zero.
      }, model));
      parent = nativeId;
    }
    if (turns.length === 0) return null;
    const metadata = isRecord(thread.thread_metadata) ? thread.thread_metadata : {};
    const first = entries[0] ?? {};
    const title = stringValue(metadata, "title") ?? stringValue(first, "thread_title") ?? stringValue(first, "query_str");
    const models = [...new Set(turns.map((turn) => turn.model).filter((model): model is string => !!model))];
    return {
      ...seed,
      source: { ...seed.source, nativeSessionId: stringValue(first, "context_uuid") ?? seed.source.nativeSessionId ?? seed.id },
      ...(title ? { title } : {}),
      ...(seed.models.length === 0 && models.length > 0 ? { models } : {}),
      createdAt: isoOr(metadata.created_at, turns[0]!.createdAt),
      updatedAt: isoOr(metadata.updated_at, turns.at(-1)!.createdAt),
      turns,
    };
  }
}
