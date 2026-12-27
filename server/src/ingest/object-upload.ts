import type { ObjectStorage } from "./object-storage.js";

/**
 * An object written as its bytes arrive. Nothing is visible under the key
 * until `complete`, and `abort` leaves nothing behind, so an upload whose
 * digest turns out wrong can be dropped after it was written.
 */
export interface ObjectUpload {
  write(chunk: Uint8Array): Promise<void>;
  complete(): Promise<void>;
  abort(): Promise<void>;
}

/** The multipart calls of an S3 API. */
export interface MultipartPort {
  putObject(input: { bucket: string; key: string; body: Uint8Array; contentType: string }): Promise<void>;
  createMultipartUpload(input: { bucket: string; key: string; contentType: string }): Promise<string>;
  uploadPart(input: { bucket: string; key: string; uploadId: string; partNumber: number; body: Uint8Array }): Promise<string>;
  completeMultipartUpload(input: { bucket: string; key: string; uploadId: string; parts: { partNumber: number; etag: string }[] }): Promise<void>;
  abortMultipartUpload(input: { bucket: string; key: string; uploadId: string }): Promise<void>;
}

/**
 * Bytes per part. S3 wants at least 5 MiB for every part but the last, and an
 * upload holds one part in memory, so this is also what one upload costs the
 * API whatever the size of the file.
 */
export const PART_BYTES = 8 * 1024 * 1024;

/**
 * Writes an object in parts as the bytes come.
 *
 * An object smaller than one part is written with a single PUT at the end,
 * so the common small upload costs what it did before.
 */
export class MultipartUpload implements ObjectUpload {
  private pending: Uint8Array[] = [];
  private pendingBytes = 0;
  private uploadId: string | null = null;
  private readonly parts: { partNumber: number; etag: string }[] = [];

  constructor(
    private readonly port: MultipartPort,
    private readonly target: { bucket: string; key: string; contentType: string },
    private readonly partBytes = PART_BYTES,
  ) {}

  async write(chunk: Uint8Array): Promise<void> {
    this.pending.push(chunk);
    this.pendingBytes += chunk.byteLength;
    if (this.pendingBytes >= this.partBytes) await this.flush();
  }

  async complete(): Promise<void> {
    const { bucket, key, contentType } = this.target;
    if (this.uploadId === null) {
      await this.port.putObject({ bucket, key, contentType, body: this.take() });
      return;
    }
    if (this.pendingBytes > 0) await this.flush();
    await this.port.completeMultipartUpload({ bucket, key, uploadId: this.uploadId, parts: this.parts });
  }

  async abort(): Promise<void> {
    this.pending = [];
    this.pendingBytes = 0;
    if (this.uploadId === null) return;
    const uploadId = this.uploadId;
    this.uploadId = null;
    await this.port.abortMultipartUpload({ bucket: this.target.bucket, key: this.target.key, uploadId });
  }

  private take(): Buffer {
    const body = Buffer.concat(this.pending, this.pendingBytes);
    this.pending = [];
    this.pendingBytes = 0;
    return body;
  }

  private async flush(): Promise<void> {
    const { bucket, key, contentType } = this.target;
    this.uploadId ??= await this.port.createMultipartUpload({ bucket, key, contentType });
    const partNumber = this.parts.length + 1;
    const etag = await this.port.uploadPart({ bucket, key, uploadId: this.uploadId, partNumber, body: this.take() });
    this.parts.push({ partNumber, etag });
  }
}

/** For storage that can only take an object whole: the bytes are collected and put at the end. */
class WholeUpload implements ObjectUpload {
  private chunks: Uint8Array[] = [];

  constructor(private readonly storage: Pick<ObjectStorage, "put">, private readonly key: string, private readonly contentType: string) {}

  write(chunk: Uint8Array): Promise<void> {
    this.chunks.push(chunk);
    return Promise.resolve();
  }

  async complete(): Promise<void> {
    await this.storage.put(this.key, Buffer.concat(this.chunks), this.contentType);
    this.chunks = [];
  }

  abort(): Promise<void> {
    this.chunks = [];
    return Promise.resolve();
  }
}

/** Collects the bytes and puts the object whole when completed. */
export function wholeUpload(storage: Pick<ObjectStorage, "put">, key: string, contentType: string): ObjectUpload {
  return new WholeUpload(storage, key, contentType);
}

/** An upload to the storage, in parts where it can and whole where it cannot. */
export function startUpload(storage: ObjectStorage, key: string, contentType: string): ObjectUpload {
  return storage.upload ? storage.upload(key, contentType) : wholeUpload(storage, key, contentType);
}