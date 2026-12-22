import type { ContentBlock, Session, Turn } from "../../canonical/src/generated.js";
import { contentBlocks } from "./chatgpt-content.js";
import { incrementUuid, isRecord, mapParent, stringValue, turnId, withModelAndTokens } from "./common.js";
import type { SessionSeed } from "./types.js";

/**
 * One ChatGPT conversation object as a canonical session.
 *
 * The data export holds a list of these, and the site's own conversation
 * endpoint (`/backend-api/conversation/<id>`), which account sync reads, answers
 * with one. Both are the same object: `title`, `mapping`, `current_node` and
 * the timestamps, so the export parser and the account-sync parser share this.
 */

interface MappingNode {
  readonly id: string;
  readonly parent: string | null;
  readonly children: readonly string[];
  readonly message: Record<string, unknown> | null;
}

function readMapping(value: unknown): Map<string, MappingNode> {
  const nodes = new Map<string, MappingNode>();
  if (!isRecord(value)) return nodes;
  for (const [id, entry] of Object.entries(value)) {
    if (!isRecord(entry)) continue;
    nodes.set(id, {
      id,
      parent: typeof entry.parent === "string" ? entry.parent : null,
      children: Array.isArray(entry.children) ? entry.children.filter((child): child is string => typeof child === "string") : [],
      message: isRecord(entry.message) ? entry.message : null,
    });
  }
  return nodes;
}

/**
 * ChatGPT stores a conversation as a tree, not a list: regenerated answers
 * become sibling branches. Depth-first from the roots keeps each branch
 * contiguous and preserves the order a reader saw, which a plain
 * Object.values() over the mapping does not guarantee.
 */
function depthFirst(nodes: Map<string, MappingNode>): MappingNode[] {
  const roots = [...nodes.values()].filter((node) => node.parent === null || !nodes.has(node.parent));
  const ordered: MappingNode[] = [];
  const visited = new Set<string>();
  const stack = [...roots].reverse();
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (visited.has(node.id)) continue;
    visited.add(node.id);
    ordered.push(node);
    for (const childId of [...node.children].reverse()) {
      const child = nodes.get(childId);
      if (child) stack.push(child);
    }
  }
  return ordered;
}

function role(message: Record<string, unknown>): Turn["role"] {
  const author = isRecord(message.author) ? stringValue(message.author, "role") : null;
  return author === "assistant" || author === "tool" || author === "system" ? author : "user";
}

/**
 * Distance block ids sit from the session id.
 *
 * Turn ids come from the export's own node ids, which sit near the session id,
 * so numbering blocks upward from either lands on a turn id: a session …140
 * with turns …141 and …142 minted a block …142. Blocks get their own range and
 * a counter that runs for the whole session, which also keeps them unique when
 * one turn is assembled from several export nodes. Numbering per node gave
 * every step of an answer the same block id.
 */
const BLOCK_ID_BASE = 0x2000000;

/**
 * `parts` entries are strings for ordinary text and objects for images and
 * other attachments. content_type distinguishes the model's private reasoning
 * from what it said, and a message addressed to a tool rather than to the user
 * is a call, which the canonical model keeps as separate block kinds.
 */
function blocks(message: Record<string, unknown>, mint: () => string, mintAttachment = mint): ContentBlock[] {
  const content = isRecord(message.content) ? message.content : null;
  const uploads = attachments(message, mintAttachment);
  if (!content) return uploads;
  const contentType = stringValue(content, "content_type") ?? "text";
  const produced = uploads;

  const recipient = stringValue(message, "recipient");
  if (contentType === "code" && recipient && recipient !== "all") {
    const argumentText = Array.isArray(content.parts)
      ? content.parts.filter((part): part is string => typeof part === "string").join("")
      : stringValue(content, "text") ?? "";
    let data: Record<string, unknown> = {};
    try {
      const decoded: unknown = JSON.parse(argumentText);
      if (isRecord(decoded)) data = decoded;
    } catch {
      // Arguments that are not JSON are still worth keeping verbatim.
      if (argumentText.length > 0) data = { arguments: argumentText };
    }
    const metadata = isRecord(message.metadata) ? message.metadata : {};
    const callId = stringValue(metadata, "call_id") ?? stringValue(message, "id") ?? mint();
    produced.push({ id: mint(), kind: "tool_call", name: recipient, callId, data });
    return produced;
  }

  produced.push(...contentBlocks(contentType, content, mint));
  return produced;
}

/** ChatGPT keeps uploads and large pastes outside content.parts. A file
 * reference describes what was attached, never proof that we have its bytes. */
function attachments(message: Record<string, unknown>, mint: () => string): ContentBlock[] {
  const metadata = isRecord(message.metadata) ? message.metadata : {};
  if (!Array.isArray(metadata.attachments)) return [];
  const content = isRecord(message.content) ? message.content : {};
  const parts: unknown[] = Array.isArray(content.parts) ? content.parts : [];
  const seen = new Set(parts.filter(isRecord).map((part) => stringValue(part, "asset_pointer")?.split("/").at(-1)).filter(Boolean));
  const result: ContentBlock[] = [];
  for (const file of metadata.attachments as unknown[]) {
    if (!isRecord(file)) continue;
    const id = stringValue(file, "id");
    const name = stringValue(file, "name");
    if ((!id && !name) || (id && seen.has(id))) continue;
    if (id) seen.add(id);
    const mimeType = stringValue(file, "mime_type");
    const size = typeof file.size === "number" && Number.isSafeInteger(file.size) && file.size >= 0 ? file.size : undefined;
    result.push({
      id: mint(), kind: "attachment", name: name ?? "Attachment",
      ...(id ? { artifactRef: id } : {}),
      ...(mimeType ? { mimeType } : {}),
      data: { referenceOnly: true, ...(size !== undefined ? { size } : {}) },
    });
  }
  return result;
}

function timestamp(message: Record<string, unknown> | null, fallback: string): string {
  const seconds = message?.create_time;
  if (typeof seconds !== "number" || !Number.isFinite(seconds)) return fallback;
  return new Date(seconds * 1000).toISOString();
}

/** The session one conversation object makes, or null when it holds no message. */
export function chatgptSession(conversation: Record<string, unknown>, index: number, seed: SessionSeed): Session | null {
  const nodes = readMapping(conversation.mapping);
  const ordered = depthFirst(nodes).filter((node) => node.message !== null);
  // The mapping's synthetic root carries no author content. Dropping empty
  // nodes keeps ordinals contiguous rather than leaving gaps in the timeline.
  // A probe mint: this only asks whether a node has content, so it must not
  // consume ids that the real numbering would then skip.
  const kept = ordered.filter((node) => blocks(node.message!, () => "probe").length > 0);
  if (kept.length === 0) return null;

  // Keep the text block ids used by existing notes and redaction masks.
  // An upload discovered on reparse must not shift later block numbers.
  let uploadOrdinal = 0;
  const mintAttachment = () => incrementUuid(seed.id, 2 * BLOCK_ID_BASE + (uploadOrdinal += 1));
  let blockOrdinal = 0;
  const mint = () => incrementUuid(seed.id, BLOCK_ID_BASE + (blockOrdinal += 1));

  // ChatGPT writes one node per step, so a single answer arrives as a run of
  // assistant nodes: private reasoning, then any tool calls, then the reply.
  // Left as they are, one answer becomes three turns, which reads nothing
  // like the same conversation captured from any other agent. A contiguous
  // run by the same non-user author is one turn whose blocks are the steps.
  const groups: MappingNode[][] = [];
  for (const node of kept) {
    const previous = groups.at(-1);
    const author = role(node.message!);
    const continues = previous !== undefined && author !== "user" && role(previous[0]!.message!) === author;
    if (continues) previous.push(node);
    else groups.push([node]);
  }

  // A run is named by its last step: that is the reply, and it is the node
  // the following message points at. Naming it after the first step would
  // identify the turn by private reasoning and break every parent link.
  const representative = new Map<string, string>();
  for (const group of groups) {
    const head = group.at(-1)!.id;
    for (const step of group) representative.set(step.id, head);
  }

  const turns = groups.map((group, ordinal): Turn => {
    const node = group.at(-1)!;
    const message = node.message!;
    // Reattach across dropped nodes so the thread stays connected instead of
    // pointing at a parent that is not in the archive.
    let parentId: string | null = group[0]!.parent;
    while (parentId !== null && !representative.has(parentId)) parentId = nodes.get(parentId)?.parent ?? null;
    parentId = parentId === null ? null : representative.get(parentId) ?? null;
    // The model is declared on the step that produced the reply, not on the
    // reasoning that preceded it, so it is taken from whichever step in the
    // run names one rather than from the step that happens to be first.
    const model = group
      .map((step) => (isRecord(step.message?.metadata) ? stringValue(step.message.metadata, "model_slug") : null))
      .findLast((slug) => slug !== null) ?? null;
    const turnBlocks = group.flatMap((step) => blocks(step.message!, mint, mintAttachment));
    return withModelAndTokens({
      // ChatGPT's node ids are uuids in every export seen so far, so this
      // normally returns exactly what the file said.
      id: turnId(node.id, seed.id),
      ordinal,
      parentId: mapParent(parentId, seed.id),
      role: role(message),
      createdAt: timestamp(message, seed.createdAt),
      blocks: turnBlocks,
      // Neither the export nor the site records usage, so the count stays zero.
    }, model ?? seed.models[0]);
  });

  const nativeSessionId = stringValue(conversation, "conversation_id") ?? stringValue(conversation, "id") ?? `chatgpt-${index}`;
  // A fixed provider destination, never a URL supplied by the file.
  if (/^[a-f0-9-]{36}$/iu.test(nativeSessionId)) {
    for (const turn of turns) for (const block of turn.blocks) {
      if (block.kind === "attachment" && block.data?.referenceOnly === true) block.data = { ...block.data, chatgptConversationId: nativeSessionId, referenceOnly: true };
    }
  }
  const title = stringValue(conversation, "title");
  return {
    ...seed,
    id: index === 0 ? seed.id : incrementUuid(seed.id, index),
    source: { ...seed.source, nativeSessionId },
    ...(title ? { title } : {}),
    createdAt: timestamp(kept[0]!.message, seed.createdAt),
    updatedAt: timestamp(kept.at(-1)!.message, seed.updatedAt),
    turns,
  };
}
