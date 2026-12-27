import { Controller, Get, Param, ParseUUIDPipe, Res } from "@nestjs/common";
import type { Response } from "express";
import type { TenantContext } from "../archive-store.js";
import { Tenant } from "../auth.js";
import { SessionAttachmentsService } from "./session-attachments.service.js";

@Controller("sessions")
export class SessionAttachmentsController {
  constructor(private readonly attachments: SessionAttachmentsService) {}

  /** 302 to the file, or 404 `not_archived`. See `SessionAttachmentsService`. */
  @Get(":sessionId/attachments/:blockId")
  async download(
    @Tenant() context: TenantContext,
    @Param("sessionId", ParseUUIDPipe) sessionId: string,
    @Param("blockId", ParseUUIDPipe) blockId: string,
    @Res() response: Response,
  ): Promise<void> {
    const url = await this.attachments.downloadUrl(context, sessionId, blockId);
    // The location is a credential that expires in minutes. Nothing should keep it.
    response.setHeader("Cache-Control", "no-store");
    response.redirect(302, url);
  }
}
