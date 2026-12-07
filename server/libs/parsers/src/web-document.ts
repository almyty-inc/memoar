import { isRecord } from "./common.js";

/**
 * The JSON object an account-sync artifact holds, or why it holds none.
 *
 * Account sync stores what the service answered, byte for byte. A service
 * that changes its shape must leave the bytes archived and say so, so every
 * failure here is `unknown` with the raw bytes kept, never a throw.
 */
export type WebDocument =
  | { kind: "document"; value: Record<string, unknown> }
  | { kind: "unknown"; diagnostic: string; raw: Uint8Array };

export function webDocument(raw: Uint8Array, source: string): WebDocument {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(raw).toString("utf8")) as unknown;
  } catch (error) {
    return { kind: "unknown", diagnostic: `${source} is not JSON: ${error instanceof Error ? error.message : String(error)}`, raw };
  }
  if (!isRecord(value)) return { kind: "unknown", diagnostic: `${source} is not a JSON object`, raw };
  return { kind: "document", value };
}
