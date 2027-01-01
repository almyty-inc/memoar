import { Body, Controller, Get, HttpCode, Post, Query } from "@nestjs/common";
import type { TenantContext } from "../archive-store.js";
import { Tenant } from "../auth.js";
import { PackService } from "./pack.service.js";
import { BuildPackDto, SearchQueryDto } from "./search.dto.js";
import { SearchService } from "./search.service.js";

@Controller()
export class SearchController {
  constructor(private readonly search: SearchService, private readonly packs: PackService) {}

  @Get("search")
  searchSessions(@Tenant() context: TenantContext, @Query() query: SearchQueryDto): Promise<Record<string, unknown>> {
    return this.search.response(context, query.q ?? "", query.mode ?? "hybrid", {
      ...(query.agent ? { agent: query.agent } : {}),
      ...(query.workspace ? { workspace: query.workspace } : {}),
      ...(query.from ? { from: new Date(query.from) } : {}),
      ...(query.to ? { to: new Date(query.to) } : {}),
    }, query.limit ?? 30);
  }

  // Nest defaults POST to 201, but the contract documents 200: a pack is a
  // computed projection over existing sessions, not a created resource.
  @Post("pack")
  @HttpCode(200)
  pack(@Tenant() context: TenantContext, @Body() body: BuildPackDto): Promise<Record<string, unknown>> {
    return this.packs.build(context, body);
  }
}
