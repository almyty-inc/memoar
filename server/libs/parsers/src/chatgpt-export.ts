import type { Session } from "../../canonical/src/generated.js";
import { readArchiveEntry } from "./archive.js";
import { chatgptSession } from "./chatgpt-conversation.js";
import { isRecord } from "./common.js";
import type { ParseRequest, ParseResult, VersionedParser } from "./types.js";
import { parserVersion } from "./versions.js";

/** ChatGPT exports arrive as a ZIP whose payload is this file. */
const CONVERSATIONS_ENTRY = "conversations.json";

export class ChatgptExportParser implements VersionedParser {
  readonly source = "chatgpt-export";
  readonly versions = ["2026-08"] as const;

  parse(request: ParseRequest): ParseResult {
    try {
      const decoded = JSON.parse(readArchiveEntry(request.raw, CONVERSATIONS_ENTRY)) as unknown;
      // A single-conversation export is an object. A full account export is an array.
      const conversations = Array.isArray(decoded) ? decoded : [decoded];
      const sessions: Session[] = [];
      for (const [index, conversation] of conversations.entries()) {
        if (!isRecord(conversation)) continue;
        const session = chatgptSession(conversation, index, request.seed);
        if (session) sessions.push(session);
      }
      if (sessions.length === 0) {
        return { kind: "unknown", diagnostic: "chatgpt-export contained no conversations with messages", raw: request.raw };
      }
      return { kind: "parsed", parser: parserVersion(this.source), sessions };
    } catch (error) {
      return {
        kind: "unknown",
        diagnostic: `chatgpt-export decode failed: ${error instanceof Error ? error.message : String(error)}`,
        raw: request.raw,
      };
    }
  }
}
