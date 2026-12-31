import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { join } from "node:path";

/** Relative file path inside a model directory mapped to its sha256 digest. */
export type ModelDigests = Readonly<Record<string, string>>;

export class ModelChecksumError extends Error {
  constructor(readonly file: string) {
    super("model_checksum_mismatch: " + file);
  }
}

function hex(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Reads a small pinned file whole and rejects it unless its digest matches. */
export function readVerified(dir: string, file: string, digests: ModelDigests): Buffer {
  const expected = digests[file];
  if (!expected) throw new Error("model_file_not_pinned: " + file);
  const bytes = readFileSync(join(dir, file));
  if (hex(bytes) !== expected) throw new ModelChecksumError(file);
  return bytes;
}

/**
 * Streams a large pinned file through sha256. ONNX weights run to hundreds of
 * megabytes, and the runtime maps them itself, so they are hashed without
 * keeping a second copy in the heap.
 */
export async function verifyStreamed(dir: string, file: string, digests: ModelDigests): Promise<string> {
  const expected = digests[file];
  if (!expected) throw new Error("model_file_not_pinned: " + file);
  const path = join(dir, file);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, { highWaterMark: 4 << 20 })) hash.update(chunk as Buffer);
  if (hash.digest("hex") !== expected) throw new ModelChecksumError(file);
  return path;
}

export function readVerifiedJson(dir: string, file: string, digests: ModelDigests): object {
  return JSON.parse(readVerified(dir, file, digests).toString("utf8")) as object;
}
