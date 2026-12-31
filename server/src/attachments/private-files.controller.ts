import { createHash } from "node:crypto";
import { BadRequestException, ConflictException, Controller, Delete, Get, Header, Headers, HttpCode, Inject, NotFoundException, Param, ParseUUIDPipe, PayloadTooLargeException, Put, Query, Req, Res, UnprocessableEntityException } from "@nestjs/common";
import type { Request, Response } from "express";
import type { ArchiveStore, TenantContext } from "../archive-store.js";
import { Tenant } from "../auth.js";
import { contentDisposition } from "../ingest/object-storage.js";
import { decodeSourcePathHeader } from "../ingest/source-path.js";
import { releaseBody, requestChunks } from "../ingest/upload-body.js";
import { knownSourceLabels } from "../source-labels.js";
import { ARCHIVE_STORE } from "../tokens.js";

const MAX_BYTES = 25 * 1024 * 1024;

function validDigest(value: string) {
  if (!/^[a-f0-9]{64}$/.test(value)) throw new BadRequestException("Invalid file digest");
}

function basename(header?: string) {
  const name = decodeSourcePathHeader(header ?? "");
  if (!name.trim() || name.length > 200 || /[\\/\u0000-\u001f\u007f]/u.test(name)
    || /^(?:\.|id_(rsa|dsa|ecdsa|ed25519)|credentials\.json$)|\.(?:key|pem|p12|pfx|keychain(?:-db)?)$/iu.test(name)) {
    throw new BadRequestException("Private or unsupported filename");
  }
  return name;
}

// Files live outside the transcript and every share, transfer and export.
@Controller("sessions/:sessionId/files")
export class PrivateFilesController {
  constructor(@Inject(ARCHIVE_STORE) private readonly store: Pick<ArchiveStore, "privateFiles" | "getSessionPage">) {}

  private async owned(context: TenantContext, id: string): Promise<string> {
    if (context.authType !== "browser" && context.authType !== "dev") throw new NotFoundException();
    const page = await this.store.getSessionPage(context, id, 0, 1);
    if (!page || page.header.visibility.ownerId !== context.userId) throw new NotFoundException();
    const tool = page.header.source.tool;
    if (!knownSourceLabels().includes(tool) || /-(web|export|bundle)$/.test(tool)) throw new NotFoundException();
    return page.header.id;
  }

  @Get()
  @Header("Cache-Control", "private, no-store")
  async list(@Tenant() context: TenantContext, @Param("sessionId", ParseUUIDPipe) id: string) {
    return { items: await this.store.privateFiles.list(context, await this.owned(context, id)) };
  }

  @Put(":sha256")
  @Header("Cache-Control", "private, no-store")
  async upload(
    @Tenant() context: TenantContext, @Param("sessionId", ParseUUIDPipe) id: string,
    @Param("sha256") digest: string, @Query("kind") kind: string,
    @Headers("x-memoar-file-name") fileName: string | undefined, @Req() request: Request,
  ) {
    try {
      const session = await this.owned(context, id);
      validDigest(digest);
      if (kind !== "attachment" && kind !== "output") throw new BadRequestException("Select a file category");
      const name = basename(fileName);
      if (!request.is("application/octet-stream") || (request.get("content-encoding") ?? "identity") !== "identity") {
        throw new BadRequestException("Send the original file bytes");
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      const hash = createHash("sha256");
      for await (const chunk of requestChunks(request, MAX_BYTES)) {
        size += chunk.length;
        if (size > MAX_BYTES) throw new PayloadTooLargeException();
        hash.update(chunk);
        chunks.push(chunk);
      }
      if (!size) throw new BadRequestException("Empty file");
      if (hash.digest("hex") !== digest) throw new UnprocessableEntityException("File digest mismatch");
      const file = await this.store.privateFiles.put(context, session, {
        name, kind, id: digest, size, createdAt: new Date(), body: Buffer.concat(chunks, size),
      });
      if (file.name !== name || file.kind !== kind) throw new ConflictException("This session already has these bytes under a different name or category");
      return file;
    } catch (error) {
      releaseBody(request);
      throw error;
    }
  }

  @Get(":sha256")
  async download(
    @Tenant() context: TenantContext, @Param("sessionId", ParseUUIDPipe) id: string,
    @Param("sha256") digest: string, @Res() response: Response,
  ) {
    validDigest(digest);
    const file = await this.store.privateFiles.get(context, await this.owned(context, id), digest);
    if (!file) throw new NotFoundException();
    response.set({
      "Cache-Control": "private, no-store",
      "Content-Type": "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": contentDisposition(file.name),
    }).send(file.body);
  }

  @Delete(":sha256")
  @HttpCode(204)
  async remove(@Tenant() context: TenantContext, @Param("sessionId", ParseUUIDPipe) id: string, @Param("sha256") digest: string) {
    validDigest(digest);
    await this.store.privateFiles.remove(context, await this.owned(context, id), digest);
  }
}
