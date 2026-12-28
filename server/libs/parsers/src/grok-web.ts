import type { ContentBlock, Session, Turn } from "../../canonical/src/generated.js";
import { arrayValue, incrementUuid, isRecord, mapParent, stringValue, turnId, withModelAndTokens } from "./common.js";
import type { ParseRequest, ParseResult, VersionedParser } from "./types.js";
import { parserVersion } from "./versions.js";
import { webDocument } from "./web-document.js";

/**
 * A grok.com conversation as account sync fetched it.
 *
 * The desktop app reads three answers inside the person's own signed-in web
 * view and keeps them together: `conversation` (the record at
 * `/rest/app-chat/conversations/<id>`, or null), `responseNodes` (the tree from
 * `response-node`) and `responses` (from `load-responses`), each as the site
 * sent it. A response is one message of either side: `message`, `sender`,
 * `createTime`, `parentResponseId`, `model`, the searches it ran
 * (`webSearchResults`), its reasoning `steps`, uploaded files
 * (`fileAttachmentsMetadata`) and generated images. Field names follow
 * open-source readers: jackwener/OpenCLI `clis/grok/history-api.js`,
 * kenn-io/agentsview `internal/importer/grok_web_sync.go`, mvanhorn/agent-tincan
 * `internal/history/grok.go` and Sinity/polylogue `crates/sources/src/grok.rs`.
 */

/** Block ids sit in a range of their own, clear of the session and turn ids. */
const BLOCK_ID_BASE = 0x2000000;

function isoOr(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? fallback : date.toISOString();
}

function role(response: Record<string, unknown>): Turn["role"] {
  const sender = (stringValue(response, "sender") ?? "").toLowerCase();
  return sender === "human" || sender === "user" ? "user" : "assistant";
}

function strings(value: unknown): string[] {
  return (arrayValue(value) ?? []).filter((item): item is string => typeof item === "string" && item.length > 0);
}

/** A step's reasoning text, then its tool calls and their results. */
function stepBlocks(step: Record<string, unknown>, mint: () => string): ContentBlock[] {
  const out: ContentBlock[] = [];
  const text = strings(step.text).join("\n");
  if (text) out.push({ id: mint(), kind: "thinking", text });
  for (const card of (arrayValue(step.toolUsageCards) ?? []).filter(isRecord)) {
    const callId = stringValue(card, "toolUsageCardId");
    const name = Object.keys(card).find((key) => key !== "toolUsageCardId") ?? "tool";
    out.push({ id: mint(), kind: "tool_call", name, ...(callId ? { callId } : {}), data: card });
  }
  for (const result of (arrayValue(step.toolUsageResults) ?? []).filter(isRecord)) {
    const callId = stringValue(result, "toolUsageCardId");
    const name = Object.keys(result).find((key) => key !== "toolUsageCardId") ?? "tool";
    out.push({ id: mint(), kind: "tool_result", name, ...(callId ? { callId } : {}), data: result });
  }
  return out;
}

function webText(results: Record<string, unknown>[]): string {
  return results
    .map((result) => [stringValue(result, "title"), stringValue(result, "url"), stringValue(result, "preview")].filter((word): word is string => !!word).join("\n"))
    .filter((text) => text.length > 0)
    .join("\n\n");
}

function responseBlocks(response: Record<string, unknown>, mint: () => string): ContentBlock[] {
  const out: ContentBlock[] = [];
  for (const step of (arrayValue(response.steps) ?? []).filter(isRecord)) out.push(...stepBlocks(step, mint));
  const searched = (arrayValue(response.webSearchResults) ?? []).filter(isRecord);
  if (searched.length > 0) out.push({ id: mint(), kind: "tool_result", name: "web_search", text: webText(searched), data: { webSearchResults: searched } });
  // tincan: a human message whose `message` is empty said it in `query`.
  const text = stringValue(response, "message") || stringValue(response, "query");
  if (text) out.push({ id: mint(), kind: "text", text });
  for (const file of (arrayValue(response.fileAttachmentsMetadata) ?? []).filter(isRecord)) {
    const ref = stringValue(file, "fileMetadataId");
    const mime = stringValue(file, "fileMimeType");
    out.push({
      id: mint(),
      kind: "attachment",
      name: stringValue(file, "fileName") ?? "attachment",
      ...(ref ? { artifactRef: ref } : {}),
      ...(mime ? { mimeType: mime } : {}),
      data: file,
    });
  }
  for (const url of strings(response.generatedImageUrls)) {
    out.push({ id: mint(), kind: "attachment", name: url.split("/").pop() || "image", mimeType: "image/*", data: { url: new URL(url, "https://assets.grok.com/").toString() } });
  }
  return out;
}

/** Responses in the order they were written, the native order breaking ties. */
function ordered(responses: Record<string, unknown>[]): Record<string, unknown>[] {
  return responses
    .map((response, index) => ({ response, index }))
    .sort((left, right) => (stringValue(left.response, "createTime") ?? "").localeCompare(stringValue(right.response, "createTime") ?? "") || left.index - right.index)
    .map(({ response }) => response);
}

export class GrokWebParser implements VersionedParser {
  readonly source = "grok-web";
  readonly versions = ["2026-12"] as const;

  parse(request: ParseRequest): ParseResult {
    const document = webDocument(request.raw, this.source);
    if (document.kind === "unknown") return document;
    const listed = arrayValue(document.value.responses);
    if (!listed) {
      return { kind: "unknown", diagnostic: "grok-web has no `responses`: the conversation shape changed", raw: request.raw };
    }
    const session = this.toSession(document.value, listed.filter(isRecord), request);
    if (!session) return { kind: "empty", parser: parserVersion(this.source), diagnostic: "grok-web conversation holds no message" };
    return { kind: "parsed", parser: parserVersion(this.source), sessions: [session] };
  }

  private toSession(document: Record<string, unknown>, responses: Record<string, unknown>[], request: ParseRequest): Session | null {
    const seed = request.seed;
    let blockOrdinal = 0;
    const mint = () => incrementUuid(seed.id, BLOCK_ID_BASE + (blockOrdinal += 1));
    const known = new Set(responses.map((response) => stringValue(response, "responseId")).filter((id): id is string => id !== null));
    const turns: Turn[] = [];
    for (const response of ordered(responses)) {
      const blocks = responseBlocks(response, mint);
      if (blocks.length === 0) continue;
      const nativeId = stringValue(response, "responseId") ?? `response-${turns.length}`;
      const parent = stringValue(response, "parentResponseId");
      const cards = strings(response.cardAttachmentsJson);
      const ext = {
        ...(response.partial === true ? { partial: true } : {}),
        ...(cards.length > 0 ? { cardAttachmentsJson: cards } : {}),
      };
      turns.push(withModelAndTokens({
        id: turnId(nativeId, seed.id),
        ordinal: turns.length,
        parentId: mapParent(parent && known.has(parent) ? parent : null, seed.id),
        role: role(response),
        createdAt: isoOr(response.createTime, seed.createdAt),
        blocks,
        ...(Object.keys(ext).length > 0 ? { ext } : {}),
        // The site records no usage, so the count stays zero.
      }, stringValue(response, "model") ?? undefined));
    }
    if (turns.length === 0) return null;
    const conversation = isRecord(document.conversation) ? document.conversation : {};
    const title = stringValue(conversation, "title");
    const models = [...new Set(turns.map((turn) => turn.model).filter((model): model is string => !!model))];
    return {
      ...seed,
      source: { ...seed.source, nativeSessionId: stringValue(conversation, "conversationId") ?? seed.source.nativeSessionId ?? seed.id },
      ...(title ? { title } : {}),
      ...(seed.models.length === 0 && models.length > 0 ? { models } : {}),
      createdAt: isoOr(conversation.createTime, turns[0]!.createdAt),
      updatedAt: isoOr(conversation.modifyTime, turns.at(-1)!.createdAt),
      turns,
    };
  }
}
