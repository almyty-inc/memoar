import { ConflictException, PayloadTooLargeException } from "@nestjs/common";
import { createHash } from "node:crypto";
import type { ArtifactStore, TenantContext } from "../archive-store.js";
import { objectChunks, type ByteChunks, type ObjectStorage } from "./object-storage.js";
import type { ObjectUpload } from "./object-upload.js";
import type { AppendUpload } from "./upload-options.js";

/** The contract's 409 for an append the server cannot build. The client sends the whole file instead. */
export function baseMismatch(detail: string): ConflictException {
  return new ConflictException({
    type: "https://memoar.dev/problems/base-mismatch",
    title: "Append base does not match",
    status: 409,
    code: "base_mismatch",
    detail,
  });
}

/** Bytes that make up an upload, in order, and how many there must be where that is known. */
export interface UploadPiece {
  chunks: ByteChunks;
  /** When set, the piece must be exactly this long or `short` is thrown. */
  bytes?: number;
  short?: (seen: number) => Error;
}

/**
 * The base of an append upload, as a piece that streams from storage.
 *
 * The base has to be this tenant's artifact from the same capture path and
 * exactly `offset` bytes long. Each check failing is the same answer, because
 * the client's remedy is the same: send the whole file. The row is checked
 * here and the bytes as they stream, and the digest of base plus body is
 * checked by the caller, which answers a mismatch with the same 409.
 */
export async function appendBase(
  store: Pick<ArtifactStore, "getRawArtifact">,
  objects: Pick<ObjectStorage, "get" | "stream">,
  context: TenantContext,
  sourcePath: string,
  append: AppendUpload,
  limit: number,
): Promise<UploadPiece> {
  const base = await store.getRawArtifact(context, append.base);
  if (!base) throw baseMismatch("base is not an artifact of this account");
  if (base.sourcePath !== sourcePath) throw baseMismatch("base was uploaded from another source path");
  if (base.size !== append.offset) throw baseMismatch(`base is ${base.size} bytes long, not ${append.offset}`);
  if (append.offset > limit) throw new PayloadTooLargeException(`the base alone is ${append.offset} bytes, over the ${limit} byte limit`);
  return {
    chunks: await objectChunks(objects, base.objectKey),
    // The row says how long the base is. The bytes have the last word.
    bytes: append.offset,
    short: (seen) => baseMismatch(`base is ${seen} bytes long, not ${append.offset}`),
  };
}

/**
 * Hashes, counts and writes the pieces of an upload as they arrive.
 *
 * Nothing is held but the chunk in hand and the part the upload is filling,
 * so a body of a gigabyte costs what a body of a megabyte does. Past `limit`
 * the read stops with a 413, whatever the body claimed its length was: a zstd
 * body is counted as it decompresses.
 */
export async function receive(pieces: readonly UploadPiece[], limit: number, upload: ObjectUpload): Promise<{ digest: string; size: number }> {
  const hash = createHash("sha256");
  let size = 0;
  for (const piece of pieces) {
    let seen = 0;
    for await (const chunk of piece.chunks) {
      seen += chunk.byteLength;
      size += chunk.byteLength;
      if (size > limit) throw new PayloadTooLargeException(`the artifact is over the ${limit} byte limit`);
      hash.update(chunk);
      await upload.write(chunk);
    }
    if (piece.bytes !== undefined && seen !== piece.bytes) throw piece.short?.(seen) ?? new Error(`expected ${piece.bytes} bytes, read ${seen}`);
  }
  return { digest: hash.digest("hex"), size };
}