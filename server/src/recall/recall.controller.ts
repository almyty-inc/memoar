import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import type { TenantContext } from "../archive-store.js";
import { RequireScopes, Tenant } from "../auth.js";
import type { RecallEventRecord } from "./events.js";
import { CreateRecallEventDto, ListRecallCandidatesQueryDto, ListRecallEventsQueryDto, RecallFeedbackDto } from "./recall.dto.js";
import { RecallService, type RecallCandidateItem } from "./recall.service.js";
import type { ScopeTier } from "./scope.js";

/** Recall candidates, events and feedback. Every route answers 403 while the account has recall off. */
@Controller("recall")
export class RecallController {
  constructor(private readonly recall: RecallService) {}

  @Get("candidates")
  candidates(@Tenant() context: TenantContext, @Query() query: ListRecallCandidatesQueryDto): Promise<{ items: RecallCandidateItem[]; scope: ScopeTier; nextCursor: string | null }> {
    return this.recall.listCandidates(context, query);
  }

  @Get("events")
  events(@Tenant() context: TenantContext, @Query() query: ListRecallEventsQueryDto): Promise<{ items: RecallEventRecord[]; nextCursor: string | null }> {
    return this.recall.listEvents(context, query);
  }

  /** Posted by the hook on the machine, so a capture credential may write it. */
  @Post("events")
  @RequireScopes("ingest:write")
  createEvent(@Tenant() context: TenantContext, @Body() body: CreateRecallEventDto): Promise<RecallEventRecord> {
    return this.recall.createEvent(context, body);
  }

  @Post("events/:eventId/feedback")
  @HttpCode(204)
  feedback(@Tenant() context: TenantContext, @Param("eventId", ParseUUIDPipe) eventId: string, @Body() body: RecallFeedbackDto): Promise<void> {
    return this.recall.feedback(context, eventId, body);
  }
}
