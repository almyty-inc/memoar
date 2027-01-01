/**
 * Source paths and hashes for what the extension uploads.
 *
 * The desktop app uploads a conversation from
 * `<data dir>/account-sync/<service>/conversations/<id>.json` and a file from
 * `.../files/<file id>`. The extension keeps no such directory, so it names
 * the same layout under `memoar-extension/`. The archive reads a session's
 * identity from the conversation itself, not from this path, so the same
 * conversation from either client is one session. A file's path must end in
 * `/files/<file id>`, which is how the archive finds a session's attachments.
 */

const ROOT = "memoar-extension/account-sync";

/** The desktop app's safe basename for a provider id (`stored_file_name`). */
export function storedFileName(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/gu, "_");
}

export function conversationPath(serviceId: string, conversationId: string): string {
  return `${ROOT}/${serviceId}/conversations/${storedFileName(conversationId)}.json`;
}

export function filePath(serviceId: string, fileId: string): string {
  return `${ROOT}/${serviceId}/files/${storedFileName(fileId)}`;
}

/**
 * Percent-encodes a path for `x-memoar-source-path`: every byte outside the
 * RFC 3986 unreserved set as `%XX`, separators included.
 */
export function encodeSourcePath(path: string): string {
  let out = "";
  for (const byte of new TextEncoder().encode(path)) {
    const char = String.fromCharCode(byte);
    out += /[A-Za-z0-9\-._~]/u.test(char) ? char : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A UUIDv7, which the archive expects for a manifest's batch id. */
export function uuidV7(now: number = Date.now()): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let time = now;
  for (let at = 5; at >= 0; at -= 1) {
    bytes[at] = time % 256;
    time = Math.floor(time / 256);
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
