import { ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { ArchivedSession, CollectionRecord, CollectionStore, SessionStore, TeamStore, TenantContext } from "../archive-store.js";
import { uuidV7 } from "../ids.js";
import { sessionSummary } from "../sessions.js";
import { ARCHIVE_STORE } from "../tokens.js";
import type { CreateCollectionDto, UpdateCollectionDto } from "./collections.dto.js";

function collectionResponse(collection: CollectionRecord): Record<string, unknown> {
  return {
    id: collection.id,
    name: collection.name,
    ...(collection.description ? { description: collection.description } : {}),
    ...(collection.teamId ? { teamId: collection.teamId } : {}),
    sessionCount: collection.sessionIds.length,
    updatedAt: collection.updatedAt,
  };
}

@Injectable()
export class CollectionService {
  constructor(@Inject(ARCHIVE_STORE) private readonly store: CollectionStore & SessionStore & TeamStore) {}

  async list(context: TenantContext): Promise<{ items: Record<string, unknown>[] }> {
    return { items: (await this.store.listCollections(context)).map(collectionResponse) };
  }

  async create(context: TenantContext, body: CreateCollectionDto): Promise<Record<string, unknown>> {
    if (body.teamId && !await this.store.isTeamMember(body.teamId, context.userId)) {
      throw new ForbiddenException("Caller is not a member of that team");
    }
    const collection: CollectionRecord = {
      id: uuidV7(),
      tenantId: context.tenantId,
      name: body.name,
      ...(body.description ? { description: body.description } : {}),
      ...(body.teamId ? { teamId: body.teamId } : {}),
      sessionIds: [],
      updatedAt: new Date().toISOString(),
    };
    await this.store.saveCollection(context, collection);
    return collectionResponse(collection);
  }

  private async requireCollection(context: TenantContext, collectionId: string): Promise<CollectionRecord> {
    const collection = (await this.store.listCollections(context)).find((item) => item.id === collectionId);
    if (!collection) throw new NotFoundException("Collection not found");
    return collection;
  }

  async listSessions(context: TenantContext, collectionId: string): Promise<{ items: Record<string, unknown>[] }> {
    const collection = await this.requireCollection(context, collectionId);
    const sessions = await Promise.all(collection.sessionIds.map((sessionId) => this.store.getSession(context, sessionId)));
    return { items: sessions.filter((session): session is ArchivedSession => session !== null).map(sessionSummary) };
  }

  async update(context: TenantContext, collectionId: string, body: UpdateCollectionDto): Promise<Record<string, unknown>> {
    const collection = await this.requireCollection(context, collectionId);
    const description = body.description === undefined ? collection.description : body.description.trim();
    const next: CollectionRecord = {
      id: collection.id,
      tenantId: collection.tenantId,
      name: body.name?.trim() || collection.name,
      ...(description ? { description } : {}),
      ...(collection.teamId ? { teamId: collection.teamId } : {}),
      sessionIds: collection.sessionIds,
      updatedAt: new Date().toISOString(),
    };
    await this.store.saveCollection(context, next);
    return collectionResponse(next);
  }

  /** The collection goes, the sessions in it stay where they were. */
  async delete(context: TenantContext, collectionId: string): Promise<void> {
    if (!await this.store.deleteCollection(context, collectionId)) throw new NotFoundException("Collection not found");
  }

  /**
   * Several sessions in one write.
   *
   * One PUT per session raced: each read the members, added one, and wrote the
   * whole set back, so parallel requests dropped each other's additions. Ids
   * this tenant cannot read are skipped rather than failing the rest.
   */
  async addSessions(context: TenantContext, collectionId: string, sessionIds: readonly string[]): Promise<Record<string, unknown>> {
    const collection = await this.requireCollection(context, collectionId);
    const found = await this.store.getSessionHeaders(context, [...new Set(sessionIds)]);
    const members = new Set(collection.sessionIds);
    for (const header of found) members.add(header.id);
    const next = { ...collection, sessionIds: [...members], updatedAt: new Date().toISOString() };
    await this.store.saveCollection(context, next);
    return collectionResponse(next);
  }

  async setMembership(context: TenantContext, collectionId: string, sessionId: string, present: boolean): Promise<void> {
    const collection = (await this.store.listCollections(context)).find((item) => item.id === collectionId);
    if (!collection || !await this.store.getSession(context, sessionId)) throw new NotFoundException("Collection or session not found");
    const members = new Set(collection.sessionIds);
    if (present) members.add(sessionId);
    else members.delete(sessionId);
    await this.store.saveCollection(context, { ...collection, sessionIds: [...members], updatedAt: new Date().toISOString() });
  }
}
