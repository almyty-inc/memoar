import { Body, Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Res } from "@nestjs/common";
import type { Response } from "express";
import type { TenantContext } from "../archive-store.js";
import { Public, Tenant } from "../auth.js";
import { webOrigin } from "../auth/device/device.service.js";
import { PUBLIC_LIMIT, Throttle } from "../rate-limit.js";
import { renderCard } from "./public-card.js";
import { PreviewPublicShareDto, PublishSessionDto, RefreshPublicShareDto } from "./public-share.dto.js";
import type { PublicSessionView } from "./public-share.records.js";
import { PublicShareService, type PublicShareSummary } from "./public-share.service.js";

/** The owner's side: preview, publish, list, update and unpublish their public pages. */
@Controller("sharing/public")
export class PublicShareOwnerController {
  constructor(private readonly shares: PublicShareService) {}

  @Get()
  list(@Tenant() context: TenantContext): Promise<{ items: PublicShareSummary[] }> {
    return this.shares.list(context);
  }

  @Post("preview")
  @HttpCode(200)
  preview(@Tenant() context: TenantContext, @Body() body: PreviewPublicShareDto): Promise<PublicSessionView> {
    return this.shares.preview(context, body);
  }

  @Post()
  publish(@Tenant() context: TenantContext, @Body() body: PublishSessionDto): Promise<PublicShareSummary> {
    return this.shares.publish(context, body);
  }

  @Post(":shareId/snapshot")
  @HttpCode(200)
  refresh(
    @Tenant() context: TenantContext,
    @Param("shareId", ParseUUIDPipe) shareId: string,
    @Body() body: RefreshPublicShareDto,
  ): Promise<PublicShareSummary> {
    return this.shares.refresh(context, shareId, body);
  }

  @Delete(":shareId")
  @HttpCode(204)
  unpublish(@Tenant() context: TenantContext, @Param("shareId", ParseUUIDPipe) shareId: string): Promise<void> {
    return this.shares.unpublish(context, shareId);
  }
}

/**
 * The visitor's side: no account, a small budget per address, and only the
 * snapshot the owner published.
 */
@Controller("public/sessions")
@Public()
@Throttle(PUBLIC_LIMIT)
export class PublicSessionController {
  constructor(private readonly shares: PublicShareService) {}

  @Get(":slug")
  @Header("Cache-Control", "no-store")
  async read(@Param("slug") slug: string, @Res({ passthrough: true }) response: Response): Promise<PublicSessionView & { publishedAt: string; allowIndexing: boolean }> {
    const { view, allowIndexing, publishedAt } = await this.shares.read(slug);
    // An API answer is never a page to index, whatever the owner chose.
    response.setHeader("X-Robots-Tag", "noindex");
    return { ...view, publishedAt, allowIndexing };
  }

  @Get(":slug/card")
  @Header("Content-Type", "text/html; charset=utf-8")
  @Header("Cache-Control", "no-store")
  async card(@Param("slug") slug: string, @Res({ passthrough: true }) response: Response): Promise<string> {
    const { view, allowIndexing } = await this.shares.read(slug);
    if (!allowIndexing) response.setHeader("X-Robots-Tag", "noindex");
    return renderCard(view, `${webOrigin()}/s/${encodeURIComponent(slug)}`, allowIndexing);
  }
}
