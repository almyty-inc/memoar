/**
 * ChatGPT's attachment files, the desktop app's `chatgpt_files.rs`.
 *
 * A message lists them in `metadata.attachments` by a `file-...` id. The site
 * downloads one in two steps: `files/download/<id>` with the bearer header
 * answers JSON with a signed `download_url`, and that URL is then read as is,
 * without the bearer header and without cookies when it leaves chatgpt.com.
 */
import { classify, fetched, sendFile } from "./file-requests.js";
import { count, encode, isRecord, text } from "./http.js";
import type { Account, Fetch, FileRef, Files, Request, Transport } from "./types.js";

const ORIGIN = "https://chatgpt.com";
const BASE = `${ORIGIN}/backend-api`;

/** The signed link as a request. Anything but https is not followed. */
export function signed(link: string): Request | null {
  if (link.startsWith("/") && !link.startsWith("//")) return { url: `${ORIGIN}${link}`, binary: true };
  if (link.startsWith(`${ORIGIN}/`)) return { url: link, binary: true };
  return link.startsWith("https://") ? { url: link, binary: true, anonymous: true } : null;
}

function attachmentsOf(node: unknown): unknown[] {
  if (!isRecord(node) || !isRecord(node.message) || !isRecord(node.message.metadata)) return [];
  const listed = node.message.metadata.attachments;
  return Array.isArray(listed) ? listed : [];
}

export class ChatgptFiles implements Files {
  /** The link request and the file request. */
  readonly cost = 2;

  attachments(conversation: string, body: unknown): FileRef[] {
    const out: FileRef[] = [];
    const mapping = isRecord(body) && isRecord(body.mapping) ? body.mapping : {};
    // The desktop app reads the mapping as a sorted map, so the first
    // mention of a file, which names it, is the same one here.
    for (const key of Object.keys(mapping).sort()) {
      const node = mapping[key];
      for (const item of attachmentsOf(node)) {
        const id = text(item, "id");
        if (id === undefined || out.some((known) => known.id === id)) continue;
        out.push(fileRef(id, conversation, item));
      }
    }
    return out;
  }

  downloadable(): boolean {
    return true;
  }

  async download(transport: Transport, _account: Account, file: FileRef): Promise<Fetch> {
    const url = `${BASE}/files/download/${encode(file.id)}?conversation_id=${encode(file.conversation)}&inline=false`;
    const first = await sendFile(transport, { url, headers: "chatgpt-bearer" });
    if (first.kind === "done") return first.fetch;
    let body: unknown;
    try {
      body = JSON.parse(first.response.body) as unknown;
    } catch {
      return { kind: "retry", pause: false };
    }
    const link = isRecord(body) ? body.download_url : undefined;
    if (typeof link !== "string") return { kind: "not-fetched", reason: "ChatGPT gave no download link" };
    const second = signed(link);
    if (second === null) return { kind: "not-fetched", reason: "ChatGPT gave a download link memoar does not follow" };
    let answer;
    try {
      answer = await transport.send(second);
    } catch {
      return { kind: "retry", pause: true };
    }
    // A cross-origin read the file host does not allow never gets an answer.
    if (answer.status === 0) return { kind: "not-fetched", reason: "the file host did not let the web view read it" };
    const read = classify(answer);
    return read.kind === "ok" ? fetched(read.response) : read.fetch;
  }
}

function fileRef(id: string, conversation: string, item: unknown): FileRef {
  const name = text(item, "name");
  const mediaType = text(item, "mime_type");
  const size = count(item, "size");
  return {
    id,
    conversation,
    ...(name === undefined ? {} : { name }),
    ...(mediaType === undefined ? {} : { mediaType }),
    ...(size === undefined ? {} : { size }),
  };
}
