import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import type { TenantContext } from "../archive-store.js";
import { Tenant } from "../auth.js";
import type { MemoryFact } from "./memory-fact.js";
import { CreateMemoryFactDto, ListMemoryFactsQueryDto, UpdateMemoryFactDto } from "./memory-facts.dto.js";
import { MemoryFactsService } from "./memory-facts.service.js";

/**
 * Facts saved from sessions.
 *
 * Registered before `MemoryController`, whose `GET /memory/:documentId` would
 * otherwise take "facts" for a document id and refuse it as a malformed uuid.
 */
@Controller("memory/facts")
export class MemoryFactsController {
  constructor(private readonly facts: MemoryFactsService) {}

  @Get()
  list(@Tenant() context: TenantContext, @Query() query: ListMemoryFactsQueryDto): Promise<{ items: MemoryFact[] }> {
    return this.facts.list(context, query.workspace);
  }

  @Post()
  create(@Tenant() context: TenantContext, @Body() body: CreateMemoryFactDto): Promise<MemoryFact> {
    return this.facts.create(context, body);
  }

  @Patch(":factId")
  update(
    @Tenant() context: TenantContext,
    @Param("factId", ParseUUIDPipe) factId: string,
    @Body() body: UpdateMemoryFactDto,
  ): Promise<MemoryFact> {
    return this.facts.update(context, factId, body);
  }

  @Delete(":factId")
  @HttpCode(204)
  remove(@Tenant() context: TenantContext, @Param("factId", ParseUUIDPipe) factId: string): Promise<void> {
    return this.facts.remove(context, factId);
  }
}
