/**
 * Fetched conversations and files into the outbox, masked first with the
 * engine's own rules: the extension's side of the desktop app's `sink.rs`.
 * A conversation is always masked. A file only when its media type is text,
 * as the desktop queue does.
 */
import { conversationPath, filePath, sha256Hex } from "../archive/paths.js";
import { isTextMedia, type Masks, redact } from "../core.js";
import { type Outbox, toBase64 } from "../store/outbox.js";

export interface Summary {
  id: string;
  updated: string;
}

export interface FileRef {
  id: string;
  conversation: string;
  name?: string;
  mediaType?: string;
}

export class OutboxSink {
  constructor(
    private readonly service: { id: string; source: string; fileSource: string },
    private readonly outbox: Outbox,
    private readonly masks: Masks,
    private readonly clock: () => number = Date.now,
  ) {}

  private async put(source: string, sourcePath: string, bytes: Uint8Array, maskable: boolean, extra: { contentType?: string; fileName?: string }): Promise<void> {
    const masked = maskable ? redact(bytes, this.masks) : bytes;
    await this.outbox.put({
      source,
      sourcePath,
      sha256: await sha256Hex(masked),
      size: masked.length,
      modifiedAt: new Date(this.clock()).toISOString(),
      body: toBase64(masked),
      masks: { ...this.masks },
      maskable,
      ...extra,
    });
  }

  /** Keeps a conversation, or throws why not, which stops the pass. */
  async store(summary: Summary, bytes: Uint8Array): Promise<void> {
    await this.put(this.service.source, conversationPath(this.service.id, summary.id), bytes, true, {});
  }

  async storeFile(file: FileRef, bytes: Uint8Array, contentType: string | null): Promise<void> {
    await this.put(this.service.fileSource, filePath(this.service.id, file.id), bytes, isTextMedia(contentType), {
      ...(contentType === null ? {} : { contentType }),
      ...(file.name === undefined ? {} : { fileName: file.name }),
    });
  }
}
