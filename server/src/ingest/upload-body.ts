import { BadRequestException, PayloadTooLargeException, UnsupportedMediaTypeException } from "@nestjs/common";
import type { Request } from "express";
import type { Transform } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate, createZstdDecompress } from "node:zlib";
import type { ByteChunks } from "./object-storage.js";

/** The encodings body-parser decoded before the body was streamed. */
const DECODERS: Readonly<Record<string, () => Transform>> = {
  zstd: createZstdDecompress,
  gzip: createGunzip,
  deflate: createInflate,
  br: createBrotliDecompress,
};

/**
 * An upload's body as it arrives, decoded.
 *
 * Not read into memory: the caller hashes and stores each chunk and lets it
 * go, and counts the decoded bytes against the limit, so a small body that
 * decompresses past it is cut off as it grows. A plain body that says it is
 * too long is refused before a byte is read. A body some middleware already
 * read whole is passed on as it is.
 */
export function requestChunks(request: Request, limit: number): ByteChunks {
  if (Buffer.isBuffer(request.body)) return [request.body];
  if (!request.is("application/octet-stream")) throw new BadRequestException("application/octet-stream body is required");
  const encoding = (request.get("content-encoding") ?? "identity").trim().toLowerCase();
  if (encoding === "identity") {
    const length = Number(request.get("content-length"));
    if (Number.isSafeInteger(length) && length > limit) throw new PayloadTooLargeException(`the body is ${length} bytes, over the ${limit} byte limit`);
    return request;
  }
  const decoder = DECODERS[encoding];
  if (!decoder) throw new UnsupportedMediaTypeException(`content encoding "${encoding}" is not supported`);
  const stream = decoder();
  request.pipe(stream);
  return decoded(stream, encoding);
}

/** A decoder's output, with a body that is not what it claims to be refused as the caller's mistake. */
async function* decoded(stream: Transform, encoding: string): AsyncGenerator<Uint8Array> {
  try {
    for await (const chunk of stream) yield chunk as Buffer;
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && (code.startsWith("Z_") || code.startsWith("ZSTD_"))) {
      throw new BadRequestException(`the body is not valid ${encoding}`);
    }
    throw error;
  }
}

/** Lets a request whose body was not read to the end go, so its connection is not left waiting. */
export function releaseBody(request: Request): void {
  request.unpipe();
  request.resume();
}
