import { In, Like, type EntityManager } from "typeorm";
import type { Visibility } from "../../../libs/canonical/src/generated.js";
import { ContentBlockEntity, SessionEntity, SessionIdentityEntity, TurnEntity } from "../../entities.js";
import { uuidV7 } from "../../ids.js";
import type { ArchivedSession, SessionFacetCounts, SessionFilter, SessionHeader, SessionHeaderPage, SessionPage, SessionTurnPage, TenantContext } from "../context.js";
import type { PassageEmbedder, PassageIndexStore, SessionParse, SessionStore } from "../interfaces.js";
import { embeddingKey, embedSessionPassages, passageBacklog } from "./passage-embeddings.js";
import { reindexSessionPassages, storePassages, storeVocabulary } from "./passages.js";
import { firstUnheld, pathIdentity, proposalList, SESSION_LINK } from "../identity-proposal.js";
import { withoutNulBytes } from "../nul-bytes.js";
import { scopeCollidingIds, separateRepeatedIds } from "../turn-identity.js";
import { assembleSession } from "./assemble.js";
import { rowIdsHeldElsewhere, rowIdsStoredHere } from "./row-ids.js";
import { boundedSearchDocument } from "./search-document.js";
import { insertSessionRows, storeListStats } from "./session-rows.js";
import type { LineageRow } from "../lineage.js";
import { sessionFacets, sessionHeaders, sessionLineageRows, sessionListRows, sessionRowPage } from "./session-list.js";
import type { SessionStats } from "../session-stats.js";
import { sessionStats } from "./session-stats.js";
import { TenantRunner } from "./runner.js";

export class PostgresSessionStore implements SessionStore, PassageIndexStore {
  constructor(private readonly runner: TenantRunner) {}

  /**
   * Replaces a session and everything under it, one saver at a time.
   *
   * Two uploads resolving to one canonical session id is the design — the agent
   * re-sends a growing transcript as a new sha on every append — so with four
   * workers, concurrent saves of one session happen by construction. They
   * deadlocked, and the report names the cycle:
   *
   *   Process 87 waits for ShareLock on transaction 743; blocked by process 85.
   *   Process 85 waits for ShareLock on transaction 740; blocked by process 87.
   *   Process 87: UPDATE "content_blocks" SET "text" = $1 WHERE "id" = $2
   *   Process 85: UPDATE "sessions" SET "title" = $1, ... WHERE "id" = $4
   *
   * The two rows are the session and one of its blocks, taken in opposite
   * orders. A saver whose DELETE found the rows takes the block first and the
   * session row after; a saver that arrived while the first held them deletes
   * nothing, reaches the session row first, and then finds the blocks already
   * there — so `save()` turns into the UPDATE above, behind the session row it
   * is already holding. Same code, inverted order, cycle.
   *
   * The lock is on the session id, because that is the granularity the cycle
   * lives at, and it is transaction-scoped, so it is released by the commit or
   * the rollback and never outlives either. It also removes the wasted half of
   * the race: the loser no longer rewrites rows the winner just wrote.
   */
  async saveSession(context: TenantContext, captured: ArchivedSession): Promise<void> {
    // Once, before anything reads it, so every column below — and the search
    // document derived from the blocks — gets the cleaned text.
    const cleaned = withoutNulBytes(captured);
    const written = await this.runner.inTenant(context, async (manager) => {
      await manager.query("SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || $2, 0))", [context.tenantId, cleaned.id]);
      const sessionRepository = manager.getRepository(SessionEntity);
      const turnRepository = manager.getRepository(TurnEntity);
      const blockRepository = manager.getRepository(ContentBlockEntity);
      // Which of these turn and block ids a row outside this session already
      // holds, in any account, and which this session already stores in their
      // rescoped form. Asked inside the lock, so the answer is the one the
      // inserts below will meet. See `scopeCollidingIds` for why a shared id is
      // rescoped rather than refused, and `rowIdsHeldElsewhere` for why the
      // lookup cannot be an ordinary query.
      const elsewhere = await rowIdsHeldElsewhere(manager, context.tenantId, cleaned);
      const here = await rowIdsStoredHere(manager, context.tenantId, cleaned.id);
      const session = separateRepeatedIds(scopeCollidingIds(cleaned, elsewhere, here));
      await blockRepository.delete({ tenantId: context.tenantId, sessionId: session.id });
      await turnRepository.delete({ tenantId: context.tenantId, sessionId: session.id });
      const searchDocument = boundedSearchDocument(session);
      await sessionRepository.save(sessionRepository.create({
        id: session.id,
        tenantId: context.tenantId,
        source: session.source,
        workspace: session.workspace,
        capturedCreatedAt: new Date(session.createdAt),
        capturedUpdatedAt: new Date(session.updatedAt),
        title: session.title,
        summary: session.summary ?? null,
        models: session.models,
        tokenTotals: session.tokenTotals,
        provenance: session.provenance,
        visibility: session.visibility,
        redactionStatus: session.redactionStatus,
        searchDocument,
        embedding: null,
        ext: session.ext ?? null,
      }));
      await insertSessionRows(manager, context.tenantId, session);
      await storeListStats(manager, context.tenantId, session);
      return storePassages(manager, context.tenantId, session.id, session);
    });
    await storeVocabulary(this.runner, context, written);
  }

  reindexPassages(context: TenantContext, sessionId: string): Promise<void> {
    return reindexSessionPassages(this.runner, context, sessionId);
  }

  embedPassages(context: TenantContext, sessionId: string, embedder: PassageEmbedder): Promise<number> {
    return embedSessionPassages(this.runner, context, sessionId, embedder);
  }

  passageBacklog(context: TenantContext, limit: number, embedder: PassageEmbedder | null): Promise<string[]> {
    return passageBacklog(this.runner, context, limit, embedder ? embeddingKey(embedder) : null);
  }

  async resolveSessionIdentity(
    context: TenantContext,
    identity: { sourceTool: string; sourceVersion: string; nativeSessionId: string },
    proposedSessionIds: string | readonly string[],
  ): Promise<string> {
    return this.runner.inTenant(context, async (manager) => {
      const repository = manager.getRepository(SessionIdentityEntity);
      const lookup = {
        tenantId: context.tenantId,
        sourceTool: identity.sourceTool,
        nativeSessionId: identity.nativeSessionId,
      };
      const path = pathIdentity(identity.nativeSessionId);
      if (path) {
        // Serialize a simultaneous masked and unmasked first import under one key.
        await manager.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
          [JSON.stringify([context.tenantId, identity.sourceTool, path.masked])]);
      }
      let existing = await repository.findOneBy(lookup);
      if (!existing && path) {
        if (path.masked !== identity.nativeSessionId) {
          existing = await repository.findOneBy({ ...lookup, nativeSessionId: path.masked });
        } else {
          // A mask cannot be reversed. Only inspect fallback keys from this
          // machine and tool, and require the complete verified path.
          const prior = await repository.find({
            select: { id: true, sessionId: true, nativeSessionId: true, sourceVersion: true },
            where: { ...lookup, nativeSessionId: Like(path.prefix + "%") },
          });
          existing = prior.find((row) => pathIdentity(row.nativeSessionId)?.masked === path.masked) ?? null;
          if (existing) await repository.update({ id: existing.id }, { nativeSessionId: path.masked });
        }
      }
      if (existing) {
        if (existing.sourceVersion !== identity.sourceVersion) {
          await repository.update({ id: existing.id }, { sourceVersion: identity.sourceVersion });
        }
        return existing.sessionId;
      }
      // See `firstUnheld`: a proposal another identity holds would merge two
      // conversations into one session.
      const held = await repository.findBy({ tenantId: context.tenantId, sessionId: In([...proposalList(proposedSessionIds)]) });
      const chosen = firstUnheld(proposedSessionIds, new Set(held.map((row) => row.sessionId)));
      await repository
        .createQueryBuilder()
        .insert()
        .values({
          id: uuidV7(),
          ...lookup,
          sourceVersion: identity.sourceVersion,
          sessionId: chosen,
        })
        .orIgnore()
        .execute();
      const resolved = await repository.findOneBy(lookup);
      return resolved?.sessionId ?? chosen;
    });
  }

  async saveSessionEmbedding(context: TenantContext, sessionId: string, vector: readonly number[]): Promise<void> {
    await this.runner.inTenant(context, async (manager) => {
      await manager.query(
        `UPDATE sessions SET embedding = $3::vector WHERE "tenantId" = $1 AND id = $2`,
        [context.tenantId, sessionId, `[${vector.join(",")}]`],
      );
    });
  }

  async updateSessionVisibility(context: TenantContext, sessionId: string, visibility: Visibility): Promise<boolean> {
    return this.runner.inTenant(context, async (manager) => {
      const result = await manager.getRepository(SessionEntity).update({ tenantId: context.tenantId, id: sessionId }, { visibility });
      return (result.affected ?? 0) > 0;
    });
  }

  async listSessions(context: TenantContext, filter: SessionFilter): Promise<SessionPage> {
    return this.runner.inTenant(context, async (manager) => {
      const { rows, total, nextCursor } = await sessionRowPage(manager, context, filter);
      // Hydrated together: three queries for the page, not three per session.
      const items = await this.hydrateWithManager(manager, context, rows.map((row) => row.id));
      return { items, total, nextCursor };
    });
  }

  async listSessionHeaders(context: TenantContext, filter: SessionFilter): Promise<SessionHeaderPage> {
    return this.runner.inTenant(context, async (manager) => {
      const { rows, total, nextCursor } = await sessionRowPage(manager, context, filter);
      return { items: await sessionHeaders(manager, context, rows), total, nextCursor };
    });
  }

  async sessionFacets(context: TenantContext): Promise<SessionFacetCounts> {
    return this.runner.inTenant(context, (manager) => sessionFacets(manager, context));
  }

  async sessionLineageRows(context: TenantContext): Promise<LineageRow[]> {
    return this.runner.inTenant(context, (manager) => sessionLineageRows(manager, context));
  }

  async getSession(context: TenantContext, sessionId: string): Promise<ArchivedSession | null> {
    return this.runner.inTenant(context, (manager) => this.getSessionWithManager(manager, context, sessionId));
  }

  async getSessionPage(context: TenantContext, sessionId: string, offset: number, limit: number): Promise<SessionTurnPage | null> {
    return this.runner.inTenant(context, async (manager) => {
      const sessions = manager.getRepository(SessionEntity);
      let row = await sessions.findOneBy({ id: sessionId, tenantId: context.tenantId });
      if (!row) {
        const link = await manager.getRepository(SessionIdentityEntity).findOneBy({
          tenantId: context.tenantId, sourceTool: SESSION_LINK, nativeSessionId: sessionId,
        });
        if (!link) return null;
        row = await sessions.findOneBy({ id: link.sessionId, tenantId: context.tenantId });
        if (!row) return null;
      }
      const [header] = await sessionHeaders(manager, context, [row]);
      const turns = await manager.getRepository(TurnEntity).find({
        where: { tenantId: context.tenantId, sessionId: row.id },
        order: { ordinal: "ASC" },
        skip: offset,
        take: limit,
      });
      const blocks = turns.length === 0 ? [] : await manager.getRepository(ContentBlockEntity).find({
        where: { tenantId: context.tenantId, sessionId: row.id, turnId: In(turns.map((turn) => turn.id)) },
        order: { ordinal: "ASC" },
      });
      const blocksByTurn = new Map<string, typeof blocks>();
      for (const block of blocks) {
        const list = blocksByTurn.get(block.turnId) ?? [];
        list.push(block);
        blocksByTurn.set(block.turnId, list);
      }
      return { header: header!, turns: assembleSession(row, turns, blocksByTurn).turns };
    });
  }

  /** Read off the session rows' own columns, never their turns. */
  async sessionParserVersions(context: TenantContext): Promise<Map<string, SessionParse>> {
    return this.runner.inTenant(context, async (manager) => {
      const rows: { id: string; machineId: string | null; parserVersion: string | null; title: string | null; tool: string | null }[] = await manager.query(
        `SELECT id, source->>'machineId' AS "machineId", title, source->>'tool' AS tool,
                (SELECT entry->>'parserVersion' FROM jsonb_array_elements(provenance) entry
                  WHERE entry->>'kind' = 'native' LIMIT 1) AS "parserVersion"
           FROM sessions WHERE "tenantId" = $1`,
        [context.tenantId],
      );
      return new Map(rows.map((row) => [row.id, { parserVersion: row.parserVersion, machineId: row.machineId, title: row.title, tool: row.tool }]));
    });
  }

  /** One grouped count for the whole account, not one query per source. */
  async countSessionsByMachineSource(context: TenantContext): Promise<{ machineId: string; tool: string; sessions: number }[]> {
    return this.runner.inTenant(context, async (manager) => {
      return manager.query(
        `SELECT source->>'machineId' AS "machineId", source->>'tool' AS tool, count(*)::int AS sessions
           FROM sessions
          WHERE "tenantId" = $1 AND source->>'machineId' IS NOT NULL
          GROUP BY 1, 2`,
        [context.tenantId],
      );
    });
  }

  /** One indexed count, rather than hydrating every turn to answer yes or no. */
  async sessionExists(context: TenantContext, sessionId: string): Promise<boolean> {
    return this.runner.inTenant(context, async (manager) =>
      await manager.getRepository(SessionEntity).countBy({ id: sessionId, tenantId: context.tenantId }) > 0);
  }

  /**
   * Hydrates many sessions with three queries instead of three per session.
   */
  async getSessions(context: TenantContext, sessionIds: readonly string[]): Promise<ArchivedSession[]> {
    if (sessionIds.length === 0) return [];
    return this.runner.inTenant(context, (manager) => this.hydrateWithManager(manager, context, sessionIds));
  }

  async getSessionHeaders(context: TenantContext, sessionIds: readonly string[]): Promise<SessionHeader[]> {
    if (sessionIds.length === 0) return [];
    return this.runner.inTenant(context, async (manager) => {
      const rows = await sessionListRows(manager, context, sessionIds);
      const byId = new Map((await sessionHeaders(manager, context, rows)).map((header) => [header.id, header]));
      // The caller's ranking order, without ids that no longer exist.
      return sessionIds.map((id) => byId.get(id)).filter((header): header is SessionHeader => header !== undefined);
    });
  }

  /** The same batched hydration, for callers already inside a transaction. */
  async hydrateWithManager(
    manager: EntityManager,
    context: TenantContext,
    sessionIds: readonly string[],
  ): Promise<ArchivedSession[]> {
    if (sessionIds.length === 0) return [];
    {
      const ids = [...new Set(sessionIds)];
      const [sessions, turns, blocks] = await Promise.all([
        manager.getRepository(SessionEntity).find({ where: { tenantId: context.tenantId, id: In(ids) } }),
        manager.getRepository(TurnEntity).find({ where: { tenantId: context.tenantId, sessionId: In(ids) }, order: { ordinal: "ASC" } }),
        manager.getRepository(ContentBlockEntity).find({ where: { tenantId: context.tenantId, sessionId: In(ids) }, order: { ordinal: "ASC" } }),
      ]);
      const turnsBySession = new Map<string, typeof turns>();
      for (const turn of turns) {
        const list = turnsBySession.get(turn.sessionId) ?? [];
        list.push(turn);
        turnsBySession.set(turn.sessionId, list);
      }
      const blocksByTurn = new Map<string, typeof blocks>();
      for (const block of blocks) {
        const list = blocksByTurn.get(block.turnId) ?? [];
        list.push(block);
        blocksByTurn.set(block.turnId, list);
      }
      const bySessionId = new Map(sessions.map((session) => [
        session.id,
        assembleSession(session, turnsBySession.get(session.id) ?? [], blocksByTurn),
      ]));
      // Preserve the caller's ranking order and drop ids that no longer exist.
      return sessionIds.map((id) => bySessionId.get(id)).filter((session): session is ArchivedSession => session !== undefined);
    }
  }

  async getSessionWithManager(
    manager: EntityManager,
    context: TenantContext,
    sessionId: string,
  ): Promise<ArchivedSession | null> {
    return (await this.hydrateWithManager(manager, context, [sessionId]))[0] ?? null;
  }

  async sessionStats(context: TenantContext, sessionId: string): Promise<SessionStats | null> {
    return this.runner.inTenant(context, (manager) => sessionStats(manager, context, sessionId));
  }

  async deleteSession(context: TenantContext, sessionId: string): Promise<boolean> {
    return this.runner.inTenant(context, async (manager) => {
      const result = await manager.getRepository(SessionEntity).delete({ id: sessionId, tenantId: context.tenantId });
      return (result.affected ?? 0) > 0;
    });
  }
}
