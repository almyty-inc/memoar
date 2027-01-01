/**
 * Claude's attachment files, the desktop app's `claude_files.rs`.
 *
 * A message lists them in `files_v2` and `files` by `file_uuid`, with asset
 * objects whose `url` is a same-origin path. The original, else the PDF
 * rendering, else the preview is fetched, never the thumbnail. A files-API
 * blob names no asset and is read from the organization's contents path. An
 * attachment with `extracted_content` is text already in the conversation.
 */
import { fetched, sendFile } from "./file-requests.js";
import { count, isRecord, text } from "./http.js";
import type { Account, Fetch, FileRef, Files, Transport } from "./types.js";

const ORIGIN = "https://claude.ai";
const ASSETS = ["original_asset", "document_asset", "preview_asset"] as const;
/** Stands for the organization contents path until the account is known. */
export const ORG_CONTENTS = "org:contents";
const NO_COPY = "the service names no copy to download";

function asset(item: Record<string, unknown>): string | undefined {
  for (const name of ASSETS) {
    const found = item[name];
    const url = isRecord(found) ? found.url : undefined;
    if (typeof url === "string" && url.startsWith("/api/")) return url;
  }
  return undefined;
}

function filesApi(item: Record<string, unknown>): string | undefined {
  return item.file_kind === "blob" && !("path" in item) ? ORG_CONTENTS : undefined;
}

/** The request path for a file, with the organization filled in. */
export function claudeFilePath(file: FileRef, account: Account): string | undefined {
  return file.path === ORG_CONTENTS ? `/api/organizations/${account.scope}/files/${file.id}/contents` : file.path;
}

function listed(message: unknown, list: string): Record<string, unknown>[] {
  const items = isRecord(message) ? message[list] : undefined;
  return Array.isArray(items) ? items.filter(isRecord) : [];
}

export class ClaudeFiles implements Files {
  readonly cost = 1;

  attachments(conversation: string, body: unknown): FileRef[] {
    const out: FileRef[] = [];
    const messages = isRecord(body) && Array.isArray(body.chat_messages) ? body.chat_messages : [];
    for (const message of messages) {
      for (const list of ["files_v2", "files"]) {
        for (const item of listed(message, list)) {
          if (item.extracted_content !== undefined && item.extracted_content !== null) continue;
          const id = text(item, "file_uuid") ?? text(item, "uuid");
          if (id === undefined || out.some((known) => known.id === id)) continue;
          out.push(fileRef(id, conversation, item));
        }
      }
    }
    return out;
  }

  downloadable(file: FileRef): boolean {
    return file.path !== undefined;
  }

  async download(transport: Transport, account: Account, file: FileRef): Promise<Fetch> {
    const path = claudeFilePath(file, account);
    if (path === undefined) return { kind: "not-fetched", reason: NO_COPY };
    const answer = await sendFile(transport, { url: `${ORIGIN}${path}`, binary: true });
    return answer.kind === "ok" ? fetched(answer.response) : answer.fetch;
  }
}

function fileRef(id: string, conversation: string, item: Record<string, unknown>): FileRef {
  const name = text(item, "file_name");
  const mediaType = text(item, "mime_type");
  const size = count(item, "size_bytes");
  const path = asset(item) ?? filesApi(item);
  return {
    id,
    conversation,
    ...(name === undefined ? {} : { name }),
    ...(mediaType === undefined ? {} : { mediaType }),
    ...(size === undefined ? {} : { size }),
    ...(path === undefined ? {} : { path }),
  };
}
