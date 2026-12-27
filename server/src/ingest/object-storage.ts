import {
  AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateBucketCommand, CreateMultipartUploadCommand, DeleteObjectCommand,
  GetObjectCommand, HeadBucketCommand, PutObjectCommand, S3Client, UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { MultipartUpload, wholeUpload, type MultipartPort, type ObjectUpload } from "./object-upload.js";

/** How a signed download should be served, when the storage can say so. */
export interface DownloadResponse {
  contentType?: string;
  fileName?: string;
}

/**
 * A `Content-Disposition` for a file name from somewhere else.
 *
 * The quoted form carries an ASCII stand-in with quotes, backslashes and
 * control characters replaced, and `filename*` carries the real name as
 * UTF-8, which every current browser prefers.
 */
export function contentDisposition(fileName: string): string {
  const fallback = fileName.replace(/[^\u0020-\u007e]|["\\]/gu, "_");
  // RFC 5987 leaves out the few characters encodeURIComponent keeps.
  const encoded = encodeURIComponent(fileName).replace(/['()*]/gu, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

export interface ObjectStorage {
  put(objectKey: string, bytes: Uint8Array, contentType: string): Promise<void>;
  get(objectKey: string): Promise<Uint8Array>;
  /**
   * The object's bytes as they arrive, for a reader that does not need them
   * whole. Storage without it is read with `get`. See `objectChunks`.
   */
  stream?(objectKey: string): Promise<ByteChunks>;
  /**
   * Writes an object as its bytes arrive, visible only once completed.
   * Storage without it collects the bytes and puts them whole. See `startUpload`.
   */
  upload?(objectKey: string, contentType: string): ObjectUpload;
  /** A short-lived URL for the object. `response` is honoured where the storage supports it. */
  signedDownloadUrl(objectKey: string, expiresSeconds: number, response?: DownloadResponse): Promise<string>;
  health(): Promise<void>;
}

/** Bytes in the order they arrive: a stream, or chunks already in memory. Both are read with `for await`. */
export type ByteChunks = AsyncIterable<Uint8Array> | Iterable<Uint8Array>;

const STREAM_CHUNK_BYTES = 1024 * 1024;

function* inChunks(bytes: Uint8Array): Generator<Uint8Array> {
  for (let start = 0; start < bytes.byteLength; start += STREAM_CHUNK_BYTES) yield bytes.subarray(start, start + STREAM_CHUNK_BYTES);
}

/** An object's bytes in chunks, streamed where the storage can and in one piece where it cannot. */
export async function objectChunks(storage: Pick<ObjectStorage, "get" | "stream">, objectKey: string): Promise<ByteChunks> {
  return storage.stream ? storage.stream(objectKey) : [await storage.get(objectKey)];
}

/**
 * Storage that can also remove an object. Kept off `ObjectStorage` because
 * ingest never deletes: raw bytes are kept so a later parser can read them.
 * Only the artifact cleanup removes bytes, and only ones that were never a
 * session (server/src/cleanup). Deleting a key that is not there succeeds.
 */
export interface DeletableObjectStorage extends ObjectStorage {
  delete(objectKey: string): Promise<void>;
}

export function isDeletable(storage: ObjectStorage): storage is DeletableObjectStorage {
  return typeof (storage as Partial<DeletableObjectStorage>).delete === "function";
}

export class MemoryObjectStorage implements DeletableObjectStorage {
  private readonly objects = new Map<string, Uint8Array>();
  put(objectKey: string, bytes: Uint8Array): Promise<void> {
    this.objects.set(objectKey, Uint8Array.from(bytes));
    return Promise.resolve();
  }
  delete(objectKey: string): Promise<void> {
    this.objects.delete(objectKey);
    return Promise.resolve();
  }
  get(objectKey: string): Promise<Uint8Array> {
    const value = this.objects.get(objectKey);
    return value ? Promise.resolve(Uint8Array.from(value)) : Promise.reject(new Error("object_not_found"));
  }
  /** In 1 MiB chunks, so tests of a streamed read cross chunk boundaries the way a real body does. */
  stream(objectKey: string): Promise<ByteChunks> {
    const value = this.objects.get(objectKey);
    if (!value) return Promise.reject(new Error("object_not_found"));
    return Promise.resolve(inChunks(value));
  }
  signedDownloadUrl(objectKey: string, _expiresSeconds?: number, response?: DownloadResponse): Promise<string> {
    const query = new URLSearchParams({
      ...(response?.contentType ? { "response-content-type": response.contentType } : {}),
      ...(response?.fileName ? { "response-content-disposition": contentDisposition(response.fileName) } : {}),
    }).toString();
    return Promise.resolve(`memory://memoar/${encodeURIComponent(objectKey)}${query ? `?${query}` : ""}`);
  }
  health(): Promise<void> { return Promise.resolve(); }
}

export interface S3ClientPort extends Partial<Omit<MultipartPort, "putObject">> {
  putObject(input: { bucket: string; key: string; body: Uint8Array; contentType: string }): Promise<void>;
  getObject(input: { bucket: string; key: string }): Promise<Uint8Array>;
  getObjectStream?(input: { bucket: string; key: string }): Promise<ByteChunks>;
  signedGetUrl(input: { bucket: string; key: string; expiresSeconds: number; response?: DownloadResponse }): Promise<string>;
  ensureBucket(bucket: string): Promise<void>;
  deleteObject(input: { bucket: string; key: string }): Promise<void>;
}

function isMultipart(client: S3ClientPort): client is S3ClientPort & MultipartPort {
  return typeof client.createMultipartUpload === "function" && typeof client.uploadPart === "function"
    && typeof client.completeMultipartUpload === "function" && typeof client.abortMultipartUpload === "function";
}

export class AwsS3ClientPort implements S3ClientPort {
  private readonly internal: S3Client;
  private readonly publicSigner: S3Client;

  /**
   * Path-style addressing, unless the provider wants the other kind.
   *
   * A local S3 server takes `bucket/key` in the path. Amazon deprecated that, and
   * DigitalOcean Spaces documents the opposite — its own SDK guidance is to set
   * `forcePathStyle` to false and use the virtual-hosted form,
   * `bucket.fra1.digitaloceanspaces.com`. Hard-coding `true` meant a provider
   * could only be adopted by editing this file, and the failure it produces is
   * a signature error rather than a connection error, which reads like bad
   * credentials rather than the wrong address shape.
   *
   * The default stays `true`, so the local Compose stack and every existing
   * deployment behave exactly as before. Path-style presigned URLs also cannot
   * be served through a CDN, which is the other reason a provider might want
   * this turned off.
   */
  constructor(config: {
    endpoint: string; publicEndpoint?: string; region: string;
    accessKeyId: string; secretAccessKey: string; forcePathStyle?: boolean;
  }) {
    const shared = {
      region: config.region,
      forcePathStyle: config.forcePathStyle ?? true,
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    };
    this.internal = new S3Client({ ...shared, endpoint: config.endpoint });
    this.publicSigner = config.publicEndpoint
      ? new S3Client({ ...shared, endpoint: config.publicEndpoint })
      : this.internal;
  }

  async putObject(input: { bucket: string; key: string; body: Uint8Array; contentType: string }): Promise<void> {
    await this.internal.send(new PutObjectCommand({ Bucket: input.bucket, Key: input.key, Body: input.body, ContentType: input.contentType }));
  }

  async createMultipartUpload(input: { bucket: string; key: string; contentType: string }): Promise<string> {
    const response = await this.internal.send(new CreateMultipartUploadCommand({ Bucket: input.bucket, Key: input.key, ContentType: input.contentType }));
    if (!response.UploadId) throw new Error("multipart_upload_not_started");
    return response.UploadId;
  }

  async uploadPart(input: { bucket: string; key: string; uploadId: string; partNumber: number; body: Uint8Array }): Promise<string> {
    const response = await this.internal.send(new UploadPartCommand({
      Bucket: input.bucket, Key: input.key, UploadId: input.uploadId, PartNumber: input.partNumber, Body: input.body,
    }));
    if (!response.ETag) throw new Error("multipart_part_without_etag");
    return response.ETag;
  }

  async completeMultipartUpload(input: { bucket: string; key: string; uploadId: string; parts: { partNumber: number; etag: string }[] }): Promise<void> {
    await this.internal.send(new CompleteMultipartUploadCommand({
      Bucket: input.bucket, Key: input.key, UploadId: input.uploadId,
      MultipartUpload: { Parts: input.parts.map((part) => ({ PartNumber: part.partNumber, ETag: part.etag })) },
    }));
  }

  async abortMultipartUpload(input: { bucket: string; key: string; uploadId: string }): Promise<void> {
    await this.internal.send(new AbortMultipartUploadCommand({ Bucket: input.bucket, Key: input.key, UploadId: input.uploadId }));
  }

  async getObject(input: { bucket: string; key: string }): Promise<Uint8Array> {
    const response = await this.internal.send(new GetObjectCommand({ Bucket: input.bucket, Key: input.key }));
    if (!response.Body) throw new Error("object_not_found");
    return response.Body.transformToByteArray();
  }

  /** The body as it arrives. In Node the SDK hands back a readable stream, which is async iterable. */
  async getObjectStream(input: { bucket: string; key: string }): Promise<ByteChunks> {
    const response = await this.internal.send(new GetObjectCommand({ Bucket: input.bucket, Key: input.key }));
    const body: unknown = response.Body;
    if (!body) throw new Error("object_not_found");
    if (typeof (body as Partial<AsyncIterable<Uint8Array>>)[Symbol.asyncIterator] === "function") return body as AsyncIterable<Uint8Array>;
    return [await response.Body!.transformToByteArray()];
  }

  signedGetUrl(input: { bucket: string; key: string; expiresSeconds: number; response?: DownloadResponse }): Promise<string> {
    return getSignedUrl(this.publicSigner, new GetObjectCommand({
      Bucket: input.bucket,
      Key: input.key,
      ...(input.response?.contentType ? { ResponseContentType: input.response.contentType } : {}),
      ...(input.response?.fileName ? { ResponseContentDisposition: contentDisposition(input.response.fileName) } : {}),
    }), { expiresIn: input.expiresSeconds });
  }

  async deleteObject(input: { bucket: string; key: string }): Promise<void> {
    await this.internal.send(new DeleteObjectCommand({ Bucket: input.bucket, Key: input.key }));
  }

  async ensureBucket(bucket: string): Promise<void> {
    try {
      await this.internal.send(new HeadBucketCommand({ Bucket: bucket }));
    } catch (error) {
      const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      const name = (error as { name?: string }).name;
      if (status !== 404 && name !== "NotFound" && name !== "NoSuchBucket") throw error;
      await this.internal.send(new CreateBucketCommand({ Bucket: bucket }));
    }
  }
}

export class S3ObjectStorage implements DeletableObjectStorage {
  delete(objectKey: string): Promise<void> { return this.client.deleteObject({ bucket: this.bucket, key: objectKey }); }
  constructor(private readonly client: S3ClientPort, private readonly bucket: string) {}
  put(objectKey: string, bytes: Uint8Array, contentType: string): Promise<void> {
    return this.client.putObject({ bucket: this.bucket, key: objectKey, body: bytes, contentType });
  }
  get(objectKey: string): Promise<Uint8Array> { return this.client.getObject({ bucket: this.bucket, key: objectKey }); }
  stream(objectKey: string): Promise<ByteChunks> {
    if (this.client.getObjectStream) return this.client.getObjectStream({ bucket: this.bucket, key: objectKey });
    return this.get(objectKey).then((bytes) => [bytes]);
  }
  /** In parts where the client speaks multipart, which the AWS client does, and whole otherwise. */
  upload(objectKey: string, contentType: string): ObjectUpload {
    const target = { bucket: this.bucket, key: objectKey, contentType };
    return isMultipart(this.client) ? new MultipartUpload(this.client, target) : wholeUpload(this, objectKey, contentType);
  }
  signedDownloadUrl(objectKey: string, expiresSeconds: number, response?: DownloadResponse): Promise<string> {
    return this.client.signedGetUrl({ bucket: this.bucket, key: objectKey, expiresSeconds, ...(response ? { response } : {}) });
  }
  health(): Promise<void> { return this.client.ensureBucket(this.bucket); }
}
