/**
 * Fetched conversations and files into the outbox, masked first: the desktop
 * app's `sink.rs` and the queue's enqueue step in one.
 *
 * A conversation is the service's answer, unchanged but for the masks. A file
 * is masked only when its media type is text, as the desktop queue does.
 */
import { conversationPath, filePath, sha256Hex } from "../archive/paths.js";
import { isTextMedia, maskArtifact } from "../mask/artifact.js";
import { NO_MASKS, type RedactionConfig } from "../mask/redact.js";
import type { ServiceInfo, Summary } from "../services/types.js";
import type { Outbox } from "../store/outbox.js";
import { toBase64 } from "../store/outbox.js";
import type { StateStore } from "../store/state-store.js";
import type { Download, Sink } from "./engine.js";
import type { SyncState } from "./state.js";

const ENCODER = new TextEncoder();

export class OutboxSink implements Sink {
  constructor(
    private readonly serviceId: string,
    private readonly outbox: Outbox,
    private readonly states: StateStore,
    private readonly masks: RedactionConfig,
    private readonly clock: () => number = Date.now,
  ) {}

  async store(service: ServiceInfo, summary: Summary, body: string): Promise<void> {
    const masked = maskArtifact(ENCODER.encode(body), this.masks);
    await this.outbox.put({
      source: service.source,
      sourcePath: conversationPath(service.id, summary.id),
      sha256: await sha256Hex(masked.bytes),
      size: masked.bytes.length,
      modifiedAt: new Date(this.clock()).toISOString(),
      body: toBase64(masked.bytes),
    });
  }

  async storeFile(service: ServiceInfo, download: Download): Promise<void> {
    const masks = isTextMedia(download.contentType) ? this.masks : NO_MASKS;
    const masked = maskArtifact(download.bytes, masks);
    await this.outbox.put({
      source: service.fileSource,
      sourcePath: filePath(service.id, download.file.id),
      sha256: await sha256Hex(masked.bytes),
      size: masked.bytes.length,
      modifiedAt: new Date(this.clock()).toISOString(),
      body: toBase64(masked.bytes),
      ...(download.contentType === null ? {} : { contentType: download.contentType }),
      ...(download.file.name === undefined ? {} : { fileName: download.file.name }),
    });
  }

  /** Conversations leave this computer once uploaded, so none is kept to read again. */
  stored(): Promise<string | null> {
    return Promise.resolve(null);
  }

  async checkpoint(state: SyncState): Promise<void> {
    // A state that could not be saved costs a repeated fetch, not data.
    try {
      await this.states.save(this.serviceId, state);
    } catch {
      // Storage full or the worker shutting down.
    }
  }
}
