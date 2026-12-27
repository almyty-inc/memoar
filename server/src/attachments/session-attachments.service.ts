import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { AttachmentStore, TenantContext } from "../archive-store.js";
import type { ObjectStorage } from "../ingest/object-storage.js";
import { ARCHIVE_STORE, OBJECT_STORAGE } from "../tokens.js";
import { attachmentFiles } from "./attachment-archive.js";

/** Long enough to start a download, short enough that a copied link soon stops working. */
export const ATTACHMENT_URL_TTL_SECONDS = 300;

function notArchived(): NotFoundException {
  return new NotFoundException({
    type: "https://memoar.dev/problems/not-archived",
    title: "Attachment not archived",
    status: 404,
    code: "not_archived",
    detail: "The archive holds no file for this attachment, and it does not guess a file's contents.",
  });
}

/**
 * The bytes behind one attachment block, as a short-lived signed URL.
 *
 * The block is looked up in the caller's own archive, so a session of another
 * account is as absent as one that never existed, exactly as reading it is.
 */
@Injectable()
export class SessionAttachmentsService {
  constructor(
    @Inject(ARCHIVE_STORE) private readonly store: AttachmentStore,
    @Inject(OBJECT_STORAGE) private readonly objects: ObjectStorage,
  ) {}

  async downloadUrl(context: TenantContext, sessionId: string, blockId: string): Promise<string> {
    const found = await this.store.findSessionBlock(context, sessionId, blockId);
    if (!found || found.block.kind !== "attachment") throw new NotFoundException("Attachment not found");
    const fileId = found.block.artifactRef;
    if (!fileId) throw notArchived();
    const file = (await attachmentFiles(this.store, context, found.tool, [fileId])).get(fileId);
    if (!file) throw notArchived();
    const contentType = file.contentType ?? found.block.mimeType ?? undefined;
    const fileName = file.fileName ?? found.block.name ?? undefined;
    return this.objects.signedDownloadUrl(file.objectKey, ATTACHMENT_URL_TTL_SECONDS, {
      ...(contentType ? { contentType } : {}),
      ...(fileName ? { fileName } : {}),
    });
  }
}
