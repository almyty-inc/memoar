import { Inject, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import type { ArtifactStore, RawArtifactRecord, TenantContext } from "../archive-store.js";
import { uuidV7 } from "../ids.js";
import { artifactsIngested, ingestBytes } from "../metrics/metrics.registry.js";
import { ARCHIVE_STORE, JOB_QUEUE, OBJECT_STORAGE } from "../tokens.js";
import { appendBase, baseMismatch, receive, type UploadPiece } from "./append-upload.js";
import { isAttachmentSource } from "./attachment-source.js";
import { ingestLimit } from "./limits.js";
import { type JobQueue } from "./queues.js";
import { parseJobData, parseJobId, SETTLE_JOB, settleDelayMs, settleJobId } from "./settle.js";
import type { ByteChunks, ObjectStorage } from "./object-storage.js";
import { startUpload } from "./object-upload.js";
import type { UploadOptions } from "./upload-options.js";

@Injectable()
export class IngestService {
  constructor(
    @Inject(ARCHIVE_STORE) private readonly store: ArtifactStore,
    @Inject(OBJECT_STORAGE) private readonly objects: ObjectStorage,
    @Inject(JOB_QUEUE) private readonly queue: JobQueue,
  ) {}

  /**
   * The ingest outcome for one artifact, without its bytes.
   *
   * The server records exactly why an artifact could not be parsed, but until
   * now nothing could read it back, so a client could only poll for a canonical
   * session that was never going to appear and give up with a timeout.
   */
  async status(context: TenantContext, sha256: string): Promise<Record<string, unknown>> {
    const artifact = await this.store.getRawArtifact(context, sha256);
    if (!artifact) throw new NotFoundException("Artifact not found");
    return {
      sha256: artifact.sha256,
      status: artifact.status,
      sessionIds: artifact.sessionIds,
      source: artifact.source,
      sourcePath: artifact.sourcePath,
      capturedAt: artifact.capturedAt,
      diagnostic: artifact.diagnostic,
    };
  }

  /**
   * Stores one artifact under its digest.
   *
   * The body streams into storage as it arrives and is hashed on the way, so
   * the API never holds the file. An append upload streams its base from
   * storage first, so the digest, the size and the stored bytes are always
   * those of the whole file. Nothing is visible under the key until the digest
   * has matched. A `<service>-file` upload is kept as `stored_attachment` and
   * never queued for parsing.
   */
  async putRaw(
    context: TenantContext, sha256: string, source: string, sourcePath: string, body: Uint8Array | ByteChunks, options: UploadOptions = {},
  ): Promise<{ created: boolean; artifact: RawArtifactRecord }> {
    const limit = ingestLimit(source);
    const pieces: UploadPiece[] = [];
    if (options.append) pieces.push(await appendBase(this.store, this.objects, context, sourcePath, options.append, limit));
    pieces.push({ chunks: body instanceof Uint8Array ? [body] : body });
    const attachment = isAttachmentSource(source);
    const contentType = attachment ? options.attachment?.contentType ?? null : null;
    const objectKey = `tenants/${context.tenantId}/raw/${sha256}`;
    const upload = startUpload(this.objects, objectKey, contentType ?? "application/octet-stream");
    let size: number;
    try {
      const received = await receive(pieces, limit, upload);
      if (received.digest !== sha256) {
        if (options.append) throw baseMismatch("base plus body does not hash to the path digest");
        throw new UnprocessableEntityException("Artifact digest does not match the path digest");
      }
      size = received.size;
    } catch (error) {
      await upload.abort();
      throw error;
    }
    // Written before the row, so a row never names bytes that are not there.
    // A re-offer writes the same bytes under the same key again.
    await upload.complete();
    const artifact: RawArtifactRecord = {
      id: uuidV7(), tenantId: context.tenantId, sessionIds: [], sha256, size,
      objectKey, status: attachment ? "stored_attachment" : "stored", source, sourcePath, capturedAt: new Date().toISOString(), diagnostic: null,
      ...(attachment ? { contentType, fileName: options.attachment?.fileName ?? null } : {}),
    };
    const created = await this.store.saveRawArtifact(context, artifact);
    // Counted apart, because they mean different things: "stored" is new
    // capture arriving, "duplicate" is an agent re-offering what is already
    // held, and a machine that only ever produces duplicates is a machine whose
    // capture has quietly stopped moving.
    artifactsIngested.inc({ result: created ? "stored" : "duplicate" });
    if (created) ingestBytes.inc(size);
    // The row that is actually held, not the one minted for this request.
    // An artifact is identified by (tenant, sha256) and the store enforces it,
    // so a re-offer of the same bytes stores nothing — but the id above was
    // freshly generated a few lines up, and returning it handed the caller a
    // uuid naming no row, different on every re-offer of one artifact. The
    // agent re-offers a growing transcript on every append, so the identity the
    // API reported for one artifact changed dozens of times.
    const held = created ? artifact : (await this.store.getRawArtifact(context, sha256)) ?? artifact;
    // A re-offer of bytes still waiting is queued too, so an upload whose
    // first settle job was lost with Redis gets another one.
    if (held.status === "stored") await this.queueSettle(context, sha256);
    return { created, artifact: held };
  }

  /** See `ArtifactSettler`: the parse that happens even if the manifest never does. */
  private async queueSettle(context: TenantContext, sha256: string): Promise<void> {
    await this.queue.enqueue(SETTLE_JOB, parseJobData(context, sha256), {
      jobId: settleJobId(context.tenantId, sha256),
      attempts: 3,
      delay: settleDelayMs(),
    });
  }

  /**
   * What this account has collected and cannot read.
   *
   * Unparseable bytes are kept on purpose — a parser written later can still
   * read them — but nothing ever said so out loud, and that silence hides the
   * one failure capture can have without failing: a pattern pointed at the
   * wrong directory. Two sources were found doing exactly that, one of them
   * collecting an editor's terminal history instead of its conversations, for
   * as long as the pattern had existed. The count is per tool, because the
   * pattern is per tool.
   */
  async unparsed(context: TenantContext): Promise<{ items: { source: string; artifacts: number; diagnostic: string | null }[] }> {
    return { items: await this.store.countUnparsedArtifactsBySource(context) };
  }

  async delta(context: TenantContext, hashes: readonly string[]): Promise<{ missing: string[] }> {
    const present = await this.store.listArtifactHashes(context, hashes);
    return { missing: hashes.filter((hash) => !present.has(hash)) };
  }

  async manifest(context: TenantContext, manifest: { machineId: string; batchId: string; artifacts: { sha256: string; sourcePath?: string }[] }): Promise<Record<string, unknown>> {
    const present = await this.store.listArtifactHashes(context, manifest.artifacts.map((artifact) => artifact.sha256));
    const missing = [...new Set(manifest.artifacts.map((artifact) => artifact.sha256).filter((sha256) => !present.has(sha256)))];
    if (missing.length) {
      throw new UnprocessableEntityException({
        type: "https://memoar.dev/problems/missing-artifact-hashes",
        title: "Manifest references artifacts that were never uploaded",
        status: 422,
        code: "missing_artifact_hashes",
        missing,
      });
    }
    // Delta skips the PUT for identical bytes. A new mask still belongs
    // on the stored path, including when several paths share the same bytes.
    const masks = new Map<string, Set<string>>();
    for (const { sha256, sourcePath } of manifest.artifacts) {
      if (!sourcePath?.startsWith("/home/[REDACTED_USER]/")) continue;
      const offered = masks.get(sha256) ?? new Set<string>();
      offered.add(sourcePath);
      masks.set(sha256, offered);
    }
    if (masks.size) await this.store.maskArtifactPaths(context, masks);
    // Counted rather than assumed. The queue is keyed by (tenant, parse, sha),
    // so a manifest listing one artifact twice — which the agent does when two
    // watched paths resolve to the same file — only ever produced one job, and
    // the receipt still claimed two accepted and nought duplicate. A receipt
    // whose numbers are the length of the request is a receipt for the request,
    // not for the work.
    const queued = [...new Set(manifest.artifacts.map((artifact) => artifact.sha256))];
    for (const sha256 of queued) {
      await this.queue.enqueue("parse", parseJobData(context, sha256, manifest.machineId), { jobId: parseJobId(context.tenantId, sha256), attempts: 5 });
    }
    return {
      batchId: manifest.batchId,
      accepted: queued.length,
      duplicate: manifest.artifacts.length - queued.length,
      queuedAt: new Date().toISOString(),
    };
  }
}

export { DefaultPipelineSeedFactory, fallbackNativeSessionId, IngestPipeline, IngestWorker, SCANNER_ORIGIN, SUPERSEDED_DIAGNOSTIC, type PipelineSeedFactory } from "./pipeline.js";
export { ArtifactSettler, DEFAULT_SETTLE_DELAY_MS, parseJobId, SETTLE_JOB, settleDelayMs, settleJobId } from "./settle.js";
