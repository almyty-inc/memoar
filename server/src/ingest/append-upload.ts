import { ConflictException, PayloadTooLargeException } from "@nestjs/common";
import type { ArtifactStore, TenantContext } from "../archive-store.js";
import type { ObjectStorage } from "./object-storage.js";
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

/**
 * The whole file an append upload describes: base, then body.
 *
 * The base has to be this tenant's artifact from the same capture path and
 * exactly `offset` bytes long. Each check failing is the same answer, because
 * the client's remedy is the same: send the whole file. The digest of the
 * result is checked by the caller, which answers a mismatch with the same 409.
 */
export async function appendToBase(
  store: Pick<ArtifactStore, "getRawArtifact">,
  objects: Pick<ObjectStorage, "get">,
  context: TenantContext,
  sourcePath: string,
  append: AppendUpload,
  body: Uint8Array,
  limit: number,
): Promise<Buffer> {
  const base = await store.getRawArtifact(context, append.base);
  if (!base) throw baseMismatch("base is not an artifact of this account");
  if (base.sourcePath !== sourcePath) throw baseMismatch("base was uploaded from another source path");
  if (base.size !== append.offset) throw baseMismatch(`base is ${base.size} bytes long, not ${append.offset}`);
  if (append.offset + body.byteLength > limit) {
    throw new PayloadTooLargeException(`base plus body would be ${append.offset + body.byteLength} bytes, over the ${limit} byte limit`);
  }
  const held = await objects.get(base.objectKey);
  // The row says how long the base is. The bytes have the last word.
  if (held.byteLength !== append.offset) throw baseMismatch(`base is ${held.byteLength} bytes long, not ${append.offset}`);
  return Buffer.concat([held, body], append.offset + body.byteLength);
}
