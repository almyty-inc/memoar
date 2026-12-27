import { Controller, Get, Headers, Param, ParseUUIDPipe, Res } from "@nestjs/common";
import type { Response } from "express";
import type { TenantContext } from "../archive-store.js";
import { Tenant } from "../auth.js";
import { ATTACHMENT_URL_TTL_SECONDS, SessionAttachmentsService } from "./session-attachments.service.js";

@Controller("sessions")
export class SessionAttachmentsController {
  constructor(private readonly attachments: SessionAttachmentsService) {}

  /**
   * 302 to the file, or 404 `not_archived`. See `SessionAttachmentsService`.
   * A browser asks with `Accept: application/json` and gets the URL to
   * navigate to: following the redirect from script would need the bucket to
   * allow the web origin by CORS, and it does not.
   */
  @Get(":sessionId/attachments/:blockId")
  async download(
    @Tenant() context: TenantContext,
    @Param("sessionId", ParseUUIDPipe) sessionId: string,
    @Param("blockId", ParseUUIDPipe) blockId: string,
    @Headers("accept") accept: string | undefined,
    @Res() response: Response,
  ): Promise<void> {
    const url = await this.attachments.downloadUrl(context, sessionId, blockId);
    // The location is a credential that expires in minutes. Nothing should keep it.
    response.setHeader("Cache-Control", "no-store");
    if (accept?.includes("application/json")) {
      response.status(200).json({ url, expiresInSeconds: ATTACHMENT_URL_TTL_SECONDS });
      return;
    }
    response.redirect(302, url);
  }
}