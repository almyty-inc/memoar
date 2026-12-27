import { BadRequestException, Controller, Delete, Get, HttpCode, Inject, Injectable, NotFoundException, Param, ParseUUIDPipe, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import { CONTRACT_VERSION, type Session } from "../libs/canonical/src/generated.js";
import type { AnnotationStore, ArchivedSession, AttachmentStore, SessionFilter, SessionHeader, SessionStats, SessionStore, SessionTurnPage, TenantContext } from "./archive-store.js";
import { withArchivedAttachments } from "./attachments/attachment-archive.js";
import { headerOf } from "./store/session-header.js";
import { SessionLineage } from "./store/lineage.js";
import { renderSessionHtml } from "./session-html.js";
import { linksFor, type SessionLinks } from "./session-links.js";

export { renderSessionHtml };
import { Tenant } from "./auth.js";
import { sourceLabel } from "./source-labels.js";
import { withNoteCounts } from "./session-note-counts.js";
import { ARCHIVE_STORE } from "./tokens.js";

function positiveInt(value: string | undefined, fallback: number, maximum: number): number {
  const parsed = value ? Number.parseInt(value, 10) : fallback;
  return Number.isFinite(parsed) ? Math.max(1, Math.min(maximum, parsed)) : fallback;
}

/** Every non-empty value of a parameter that may repeat: `a=1&a=2` is an array, `a=1` a string. */
function queryTerms(value: unknown): string[] {
  const values: unknown[] = Array.isArray(value) ? value : [value];
  return values.filter((item): item is string => typeof item === "string" && item !== "");
}

/**
 * Active minutes: the gaps between consecutive turns, each no longer than
 * half an hour. The wall-clock span between the first and the last turn
 * counted every night and weekend a session stayed open.
 */
function durationMinutes(session: SessionHeader): number | null {
  if (session.turnCount < 2 || !session.firstTurnAt || !session.lastTurnAt) return null;
  return Math.round(session.activeSeconds / 60);
}

/**
 * The summary a list shows.
 *
 * Branch, machine, token count and duration were absent, so the client filled
 * them with "unknown", "Archived machine", "0 tokens" and "0m" — placeholders
 * that read as data on every row of the archive. Every one of them is a
 * property of the session, so every one of them is sent, and absent when the
 * session genuinely does not have it.
 */
export function sessionSummary(loaded: ArchivedSession | SessionHeader): Record<string, unknown> {
  const session = "turns" in loaded ? headerOf(loaded) : loaded;
  const minutes = durationMinutes(session);
  return {
    id: session.id,
    title: session.title,
    ...(session.summary ? { summary: session.summary } : {}),
    source: session.source.tool,
    sourceLabel: sourceLabel(session.source.tool),
    ...(session.source.machineId ? { machineId: session.source.machineId } : {}),
    workspace: session.workspace.path,
    ...(session.workspace.branch ? { branch: session.workspace.branch } : {}),
    ...(session.models[0] ? { model: session.models[0] } : {}),
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    turnCount: session.turnCount,
    tokenCount: session.tokenTotals.input + session.tokenTotals.output,
    ...(minutes === null ? {} : { durationMinutes: minutes }),
    redactionStatus: session.redactionStatus,
  };
}

/** The summary with the sessions around it: parent, earlier and later parts, sub-agents. */
function linkedSummary(session: SessionHeader, links: SessionLinks): Record<string, unknown> {
  return { ...sessionSummary(session), ...links };
}

/**
 * One page of a session's turns, in the detail shape the client reads.
 *
 * Lifted out of SessionsService because a teammate's session is fetched through
 * the team fan-out rather than through the tenant-scoped store, and had to come
 * back looking identical. Two functions building the same body is how one of
 * them ends up missing a field.
 */
export function sessionChunk(session: ArchivedSession, cursor?: string, chunkSizeValue?: string): Record<string, unknown> {
  const { offset, limit } = chunkWindow(cursor, chunkSizeValue);
  return chunkBody({ header: headerOf(session), turns: session.turns.slice(offset, offset + limit) }, offset);
}

function chunkWindow(cursor?: string, chunkSizeValue?: string): { offset: number; limit: number } {
  const parsed = cursor ? Number.parseInt(Buffer.from(cursor, "base64url").toString("utf8"), 10) : 0;
  return { offset: Number.isFinite(parsed) && parsed > 0 ? parsed : 0, limit: positiveInt(chunkSizeValue, 50, 200) };
}

function chunkBody(page: SessionTurnPage, offset: number, links: SessionLinks = {}): Record<string, unknown> {
  const nextOffset = offset + page.turns.length;
  return {
    session: linkedSummary(page.header, links),
    turns: page.turns,
    // Provenance rides the detail chunk, not the summary, so list responses
    // stay small while the detail view can show how a session got here.
    provenance: page.header.provenance,
    nextCursor: nextOffset < page.header.turnCount ? Buffer.from(String(nextOffset)).toString("base64url") : null,
  };
}

@Injectable()
export class SessionsService {
  constructor(@Inject(ARCHIVE_STORE) private readonly store: SessionStore & AnnotationStore & AttachmentStore) {}

  async list(context: TenantContext, query: Record<string, string | undefined>): Promise<Record<string, unknown>> {
    const workspaces = queryTerms((query as Record<string, unknown>).workspace);
    const filter: SessionFilter = {
      limit: positiveInt(query.limit, 30, 100),
      ...(query.cursor ? { cursor: query.cursor } : {}),
      ...(query.agent ? { agent: query.agent } : {}),
      ...(workspaces.length ? { workspace: workspaces } : {}),
      ...(query.machineId ? { machineId: query.machineId } : {}),
      ...(query.model ? { model: query.model } : {}),
      ...(query.from ? { from: new Date(query.from) } : {}),
      ...(query.to ? { to: new Date(query.to) } : {}),
    };
    const lineage = await this.lineage(context);
    // Sub-agents and earlier parts of a continued conversation are reached
    // from the session they belong to, so the list leaves them out.
    const page = await this.store.listSessionHeaders(context, { ...filter, excludeIds: lineage.hidden() });
    // The total, so a reader can be told how many sessions there are rather
    // than only how many arrived in this page.
    const items = await withNoteCounts(this.store, context, page.items.map((item) => linkedSummary(item, linksFor(lineage, item))));
    return { items, total: page.total, nextCursor: page.nextCursor };
  }

  private async lineage(context: TenantContext): Promise<SessionLineage> {
    return new SessionLineage(await this.store.sessionLineageRows(context));
  }

  /**
   * The sessions around one: every part of its conversation, oldest first and
   * including itself, and the sub-agents it ran, in the order they started.
   */
  async related(context: TenantContext, sessionId: string): Promise<Record<string, unknown>> {
    const lineage = await this.lineage(context);
    if (!await this.store.sessionExists(context, sessionId)) throw new NotFoundException("Session not found");
    const chain = lineage.chainOf(sessionId);
    const subagents = lineage.subagentsOf(sessionId);
    const headers = new Map((await this.store.getSessionHeaders(context, [...chain, ...subagents])).map((header) => [header.id, header]));
    const summaries = (ids: readonly string[]) => ids.flatMap((id) => {
      const header = headers.get(id);
      return header ? [linkedSummary(header, linksFor(lineage, header))] : [];
    });
    const parts = summaries(chain);
    const counted = await withNoteCounts(this.store, context, [...parts, ...summaries(subagents)]);
    return { chain: counted.slice(0, parts.length), subagents: counted.slice(parts.length) };
  }

  /** What a list filter offers: every agent and project in the archive, not in one page. */
  async facets(context: TenantContext): Promise<Record<string, unknown>> {
    const counts = await this.store.sessionFacets(context);
    return {
      sources: counts.sources.map((entry) => ({ ...entry, sourceLabel: sourceLabel(entry.source) })),
      workspaces: counts.workspaces,
    };
  }

  async timeline(context: TenantContext, query: Record<string, string | undefined>): Promise<Record<string, unknown>> {
    const lineage = await this.lineage(context);
    const page = await this.store.listSessionHeaders(context, {
      limit: positiveInt(query.limit, 30, 100),
      ...(query.cursor ? { cursor: query.cursor } : {}),
      excludeIds: lineage.hidden(),
    });
    const groups = new Map<string, Record<string, unknown>[]>();
    const rows = await withNoteCounts(this.store, context, page.items.map((session) => linkedSummary(session, linksFor(lineage, session))));
    for (const [index, session] of page.items.entries()) {
      const date = session.updatedAt.slice(0, 10);
      groups.set(date, [...(groups.get(date) ?? []), rows[index]!]);
    }
    return {
      groups: [...groups].map(([date, sessions]) => ({ date, sessions })),
      // How many sessions the archive holds, not how many this page carries.
      total: page.total,
      nextCursor: page.nextCursor,
    };
  }

  async getChunk(context: TenantContext, sessionId: string, cursor?: string, chunkSizeValue?: string): Promise<Record<string, unknown>> {
    const { offset, limit } = chunkWindow(cursor, chunkSizeValue);
    const page = await this.store.getSessionPage(context, sessionId, offset, limit);
    if (!page) throw new NotFoundException("Session not found");
    const turns = await withArchivedAttachments(this.store, context, page.header.source.tool, page.turns);
    // The first chunk is the one the detail view reads its header from.
    return chunkBody({ ...page, turns }, offset, offset === 0 ? linksFor(await this.lineage(context), page.header) : {});
  }

  async stats(context: TenantContext, sessionId: string): Promise<SessionStats> {
    const stats = await this.store.sessionStats(context, sessionId);
    if (!stats) throw new NotFoundException("Session not found");
    return stats;
  }

  async remove(context: TenantContext, sessionId: string): Promise<void> {
    if (!await this.store.deleteSession(context, sessionId)) throw new NotFoundException("Session not found");
  }

  async export(context: TenantContext, sessionId: string, format: string): Promise<{ contentType: string; filename: string; body: string }> {
    if (format !== "canonical" && format !== "html") {
      throw new BadRequestException({
        type: "https://memoar.dev/problems/invalid-export-format",
        title: "Invalid export format",
        status: 400,
        code: "invalid_export_format",
        detail: `format must be canonical or html, got: ${format}`,
      });
    }
    const session = await this.store.getSession(context, sessionId);
    if (!session) throw new NotFoundException("Session not found");
    if (format === "canonical") {
      return {
        contentType: "application/json",
        filename: `${session.id}.memoar.json`,
        body: JSON.stringify({ memoarBundle: CONTRACT_VERSION, sessions: [canonicalProjection(session)] }, null, 2),
      };
    }
    return { contentType: "text/html; charset=utf-8", filename: `${session.id}.html`, body: renderSessionHtml(session) };
  }
}

/** Strips the Memoar-only redaction status, leaving a pure canonical session. */
export function canonicalProjection(session: ArchivedSession): Session {
  const canonical: Session & { redactionStatus?: unknown } = { ...session };
  delete canonical.redactionStatus;
  return canonical;
}

@Controller("sessions")
export class SessionsController {
  constructor(private readonly sessions: SessionsService) {}

  @Get()
  list(@Tenant() context: TenantContext, @Query() query: Record<string, string | undefined>): Promise<Record<string, unknown>> {
    return this.sessions.list(context, query);
  }

  @Get("timeline")
  timeline(@Tenant() context: TenantContext, @Query() query: Record<string, string | undefined>): Promise<Record<string, unknown>> {
    return this.sessions.timeline(context, query);
  }

  @Get("facets")
  facets(@Tenant() context: TenantContext): Promise<Record<string, unknown>> {
    return this.sessions.facets(context);
  }

  @Get(":sessionId/related")
  related(@Tenant() context: TenantContext, @Param("sessionId", ParseUUIDPipe) sessionId: string): Promise<Record<string, unknown>> {
    return this.sessions.related(context, sessionId);
  }

  @Get(":sessionId/stats")
  stats(@Tenant() context: TenantContext, @Param("sessionId", ParseUUIDPipe) sessionId: string): Promise<SessionStats> {
    return this.sessions.stats(context, sessionId);
  }

  @Get(":sessionId/export")
  async export(
    @Tenant() context: TenantContext,
    @Param("sessionId", ParseUUIDPipe) sessionId: string,
    @Res({ passthrough: true }) response: Response,
    @Query("format") format = "canonical",
  ): Promise<string> {
    const exported = await this.sessions.export(context, sessionId, format);
    response.setHeader("content-type", exported.contentType);
    response.setHeader("content-disposition", `attachment; filename="${exported.filename}"`);
    return exported.body;
  }

  @Get(":sessionId")
  get(
    @Tenant() context: TenantContext,
    @Param("sessionId", ParseUUIDPipe) sessionId: string,
    @Query("cursor") cursor?: string,
    @Query("chunkSize") chunkSize?: string,
  ): Promise<Record<string, unknown>> {
    return this.sessions.getChunk(context, sessionId, cursor, chunkSize);
  }

  @Delete(":sessionId")
  @HttpCode(202)
  async remove(@Tenant() context: TenantContext, @Param("sessionId", ParseUUIDPipe) sessionId: string): Promise<{ queued: true }> {
    await this.sessions.remove(context, sessionId);
    return { queued: true };
  }
}
