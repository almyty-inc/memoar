import type { Request, Response, Transport } from "./types.js";

export type SyncErrorKind = "signed-out" | "throttled" | "unavailable" | "shape" | "http" | "store";

/** Why a pass stopped, or one conversation was skipped. Never holds a body. */
export class SyncError extends Error {
  private constructor(
    readonly kind: SyncErrorKind,
    message: string,
    /** Seconds the service asked to wait, for `throttled`. */
    readonly retryAfter: number | null = null,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = "SyncError";
  }

  static signedOut(): SyncError {
    return new SyncError("signed-out", "Signed out");
  }
  static throttled(retryAfter: number | null): SyncError {
    return new SyncError("throttled", "The service asked to slow down", retryAfter);
  }
  static unavailable(why: string): SyncError {
    return new SyncError("unavailable", why);
  }
  static shape(what: string): SyncError {
    return new SyncError("shape", what);
  }
  static http(status: number): SyncError {
    return new SyncError("http", `HTTP ${status}`, null, status);
  }
  static store(why: string): SyncError {
    return new SyncError("store", why);
  }

  /** Whether the pass can go on with the next conversation. */
  get skipsOne(): boolean {
    return this.kind === "shape" || this.kind === "http";
  }
}

/** A sentence for the status line. Never the response body: it is the person's data. */
export function describe(error: SyncError): string {
  switch (error.kind) {
    case "signed-out":
      return "Signed out";
    case "throttled":
      return "The service asked to slow down";
    case "unavailable":
      return `Could not reach the service: ${error.message}`;
    case "shape":
      return `The service changed how it answers (${error.message}). Update memoar`;
    case "http":
      return `The service answered HTTP ${error.status ?? 0}`;
    case "store":
      return `Could not keep a conversation: ${error.message}`;
  }
}

/** Sends through the transport, turning a failed send into `unavailable`. */
export async function send(transport: Transport, request: Request): Promise<Response> {
  try {
    return await transport.send(request);
  } catch (error) {
    if (error instanceof SyncError) throw error;
    throw SyncError.unavailable(error instanceof Error ? error.message : "the request could not be made");
  }
}

/** The response, when its status says it holds what was asked for. */
export function checked(response: Response): Response {
  const status = response.status;
  if (status >= 200 && status <= 299) return response;
  if (status === 401) throw SyncError.signedOut();
  if (status === 403 || status === 429) throw SyncError.throttled(response.retryAfter);
  if (status === 0) throw SyncError.unavailable("the request did not leave the page");
  if (status >= 500 && status <= 599) throw SyncError.unavailable(`the service answered HTTP ${status}`);
  throw SyncError.http(status);
}

/** Sends `request` and reads a JSON answer. */
export async function sendJson(transport: Transport, request: Request): Promise<unknown> {
  const response = checked(await send(transport, request));
  try {
    return JSON.parse(response.body) as unknown;
  } catch {
    throw SyncError.shape(`${pathOf(request.url)} did not answer with JSON`);
  }
}

/** The path of a URL without its query, for messages: never the query, which can carry ids. */
export function pathOf(url: string): string {
  const at = url.indexOf("://");
  const rest = at < 0 ? url : url.slice(at + 3);
  const slash = rest.indexOf("/");
  const path = slash < 0 ? "/" : rest.slice(slash);
  return path.split("?")[0] ?? path;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A non-empty string field, or undefined. */
export function text(value: unknown, field: string): string | undefined {
  if (!isRecord(value)) return undefined;
  const found = value[field];
  return typeof found === "string" && found.length > 0 ? found : undefined;
}

/** A string field, or a shape error naming it. */
export function textField(value: unknown, field: string, what: string): string {
  const found = isRecord(value) ? value[field] : undefined;
  if (typeof found !== "string") throw SyncError.shape(`${what} has no \`${field}\``);
  return found;
}

/** A stamp as text: services send strings or epoch numbers, printed as serde_json prints them. */
export function stamp(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return numberText(value);
  return undefined;
}

/** serde_json prints a float with a fractional part, and an integer without one. */
function numberText(value: number): string {
  if (Number.isInteger(value) && !Object.is(value, -0)) {
    return Math.abs(value) < 1e21 ? value.toFixed(0) : String(value);
  }
  return String(value);
}

/** A non-negative integer field, or undefined. */
export function count(value: unknown, field: string): number | undefined {
  if (!isRecord(value)) return undefined;
  const found = value[field];
  return typeof found === "number" && Number.isInteger(found) && found >= 0 ? found : undefined;
}

/** Percent-encodes one URL path segment or query value, as the desktop app does. */
export function encode(value: string): string {
  let out = "";
  for (const byte of new TextEncoder().encode(value)) {
    const char = String.fromCharCode(byte);
    out += /[A-Za-z0-9\-_.~]/u.test(char) ? char : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}
