/**
 * How a file request's answer is read, the desktop app's `files.rs` helpers.
 */
import { SyncError } from "./http.js";
import type { Fetch, Request, Response, Transport } from "./types.js";

export type Answer = { kind: "ok"; response: Response } | { kind: "done"; fetch: Fetch };

/** Reads a file request's status. 401 and 429 end the pass. */
export function classify(response: Response): Answer {
  const status = response.status;
  if (status >= 200 && status <= 299) return { kind: "ok", response };
  if (status === 401) throw SyncError.signedOut();
  if (status === 429) throw SyncError.throttled(response.retryAfter);
  if (status === 404 || status === 410) {
    return { kind: "done", fetch: { kind: "not-fetched", reason: "the service no longer has it" } };
  }
  // A refusal can be a limit as well as a missing file: stop for now.
  if (status === 0 || status === 403 || (status >= 500 && status <= 599)) {
    return { kind: "done", fetch: { kind: "retry", pause: true } };
  }
  return { kind: "done", fetch: { kind: "retry", pause: false } };
}

/** Sends one file request. One that never got an answer is retried on a later pass. */
export async function sendFile(transport: Transport, request: Request): Promise<Answer> {
  let response: Response;
  try {
    response = await transport.send(request);
  } catch {
    return { kind: "done", fetch: { kind: "retry", pause: true } };
  }
  return classify(response);
}

/** The bytes of a binary answer. */
export function fetched(response: Response): Fetch {
  try {
    const raw = atob(response.body);
    const bytes = new Uint8Array(raw.length);
    for (let at = 0; at < raw.length; at += 1) bytes[at] = raw.charCodeAt(at);
    return { kind: "fetched", bytes, contentType: response.contentType };
  } catch {
    return { kind: "retry", pause: false };
  }
}
