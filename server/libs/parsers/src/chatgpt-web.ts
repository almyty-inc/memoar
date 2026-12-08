import { chatgptSession } from "./chatgpt-conversation.js";
import { isRecord } from "./common.js";
import type { ParseRequest, ParseResult, VersionedParser } from "./types.js";
import { parserVersion } from "./versions.js";
import { webDocument } from "./web-document.js";

/**
 * A ChatGPT conversation as account sync fetched it from chatgpt.com.
 *
 * The desktop app reads `/backend-api/conversation/<id>` inside the person's
 * own signed-in web view and uploads the response body unchanged. That body
 * is the same conversation object a data export holds, so the mapping is the
 * export parser's. One artifact is one conversation.
 */
export class ChatgptWebParser implements VersionedParser {
  readonly source = "chatgpt-web";
  readonly versions = ["2026-12"] as const;

  parse(request: ParseRequest): ParseResult {
    const document = webDocument(request.raw, this.source);
    if (document.kind === "unknown") return document;
    const conversation = document.value;
    if (!isRecord(conversation.mapping)) {
      return { kind: "unknown", diagnostic: "chatgpt-web has no `mapping`: the conversation shape changed", raw: request.raw };
    }
    const session = chatgptSession(conversation, 0, request.seed);
    if (!session) return { kind: "empty", parser: parserVersion(this.source), diagnostic: "chatgpt-web conversation holds no message" };
    return { kind: "parsed", parser: parserVersion(this.source), sessions: [session] };
  }
}
