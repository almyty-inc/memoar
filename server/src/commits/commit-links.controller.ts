import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import type { TenantContext } from "../archive-store.js";
import { Tenant } from "../auth.js";
import { CommitLinkQueryDto, CommitLinkUploadDto } from "./commit-links.dto.js";
import { CommitLinksService } from "./commit-links.service.js";

@Controller()
export class CommitLinksController {
  constructor(private readonly links: CommitLinksService) {}

  // A machine credential may call it: the path is under /ingest.
  @Post("ingest/commit-links")
  @HttpCode(200)
  upload(@Tenant() context: TenantContext, @Body() body: CommitLinkUploadDto) {
    return this.links.upload(context, body);
  }

  @Get("sessions/:sessionId/commits")
  forSession(@Tenant() context: TenantContext, @Param("sessionId", ParseUUIDPipe) sessionId: string) {
    return this.links.forSession(context, sessionId);
  }

  @Get("commit-links")
  find(@Tenant() context: TenantContext, @Query() query: CommitLinkQueryDto) {
    return this.links.find(context, query);
  }
}
