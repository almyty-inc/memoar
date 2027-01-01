/* eslint-disable @typescript-eslint/require-await -- in-memory store methods intentionally satisfy the asynchronous production port. */
import type { Annotation, AnnotationKind } from "../../../libs/canonical/src/generated.js";
import { uuidV7 } from "../../ids.js";
import type { TenantContext } from "../context.js";
import { isNoteKind, noteText, type NoteKind } from "../../annotations/note-text.js";
import { keepSpan, spanFields, withSpan } from "../../annotations/source-span.js";
import type { AnnotationStore, CollectionStore, NoteMatch } from "../interfaces.js";
import type { CollectionRecord } from "../records.js";
import type { MemorySessionStore } from "./sessions.js";
import { copy, key, type MemoryTables } from "./tables.js";

function publicAnnotation(annotation: Annotation & { tenantId: string }): Annotation {
  const result = copy(annotation);
  Reflect.deleteProperty(result, "tenantId");
  return result;
}

export class MemoryAnnotationStore implements AnnotationStore {
  constructor(private readonly tables: MemoryTables, private readonly sessions: MemorySessionStore) {}

  async listAnnotations(context: TenantContext, sessionId?: string): Promise<Annotation[]> {
    return [...this.tables.annotations.values()]
      .filter((annotation) => annotation.tenantId === context.tenantId)
      .filter((annotation) => !sessionId || annotation.sessionId === sessionId)
      .map(publicAnnotation);
  }

  async noteCounts(context: TenantContext, sessionIds: readonly string[]): Promise<Map<string, number>> {
    const wanted = new Set(sessionIds);
    const counts = new Map<string, number>();
    for (const annotation of this.tables.annotations.values()) {
      if (annotation.tenantId !== context.tenantId || !wanted.has(annotation.sessionId) || !isNoteKind(annotation.kind)) continue;
      counts.set(annotation.sessionId, (counts.get(annotation.sessionId) ?? 0) + 1);
    }
    return counts;
  }

  async searchNotes(context: TenantContext, query: string, limit: number): Promise<NoteMatch[]> {
    const terms = query.toLocaleLowerCase("en-US").match(/[\p{L}\p{N}_-]+/gu) ?? [];
    if (terms.length === 0) return [];
    return [...this.tables.annotations.values()]
      .filter((annotation) => annotation.tenantId === context.tenantId && isNoteKind(annotation.kind))
      .map((annotation) => ({ annotation, text: noteText(annotation.value) }))
      .filter(({ text }) => terms.every((term) => text.toLocaleLowerCase("en-US").includes(term)))
      .sort((left, right) => right.annotation.createdAt.localeCompare(left.annotation.createdAt) || right.annotation.id.localeCompare(left.annotation.id))
      .slice(0, limit)
      .map(({ annotation, text }) => ({
        annotationId: annotation.id, sessionId: annotation.sessionId, kind: annotation.kind as NoteKind, text, ...spanFields(annotation),
      }));
  }

  async createAnnotation(
    context: TenantContext,
    input: Parameters<AnnotationStore["createAnnotation"]>[1],
  ): Promise<Annotation> {
    const session = await this.sessions.getSession(context, input.sessionId);
    if (!session) throw new Error("session_not_found");
    const now = new Date().toISOString();
    const annotation: Annotation & { tenantId: string } = {
      id: uuidV7(),
      tenantId: context.tenantId,
      sessionId: input.sessionId,
      kind: input.kind,
      value: copy(withSpan(session, input)),
      createdAt: now,
      updatedAt: now,
      ...(input.turnId ? { turnId: input.turnId } : {}),
      ...(input.blockId ? { blockId: input.blockId } : {}),
      ...(input.author ? { author: { ...input.author } } : {}),
    };
    this.tables.annotations.set(key(context.tenantId, annotation.id), annotation);
    return publicAnnotation(annotation);
  }

  async replaceAnnotations(
    context: TenantContext,
    sessionId: string,
    kind: AnnotationKind,
    values: Record<string, unknown>[],
    origin?: string,
  ): Promise<Annotation[]> {
    for (const [entry, annotation] of this.tables.annotations) {
      if (annotation.tenantId !== context.tenantId || annotation.sessionId !== sessionId || annotation.kind !== kind) continue;
      // Only this producer's own rows when it names itself: the scanner re-runs
      // on every capture and must not carry away hand-placed masks.
      if (origin !== undefined && annotation.value.origin !== origin) continue;
      this.tables.annotations.delete(entry);
    }
    const created: Annotation[] = [];
    for (const value of values) {
      created.push(await this.createAnnotation(context, {
        sessionId, kind, value: origin === undefined ? value : { ...value, origin },
      }));
    }
    return created;
  }

  async updateAnnotation(context: TenantContext, annotationId: string, value: Record<string, unknown>): Promise<Annotation | null> {
    const annotation = this.tables.annotations.get(key(context.tenantId, annotationId));
    if (!annotation) return null;
    annotation.value = copy(keepSpan(annotation, value));
    annotation.updatedAt = new Date().toISOString();
    return publicAnnotation(annotation);
  }

  async deleteAnnotation(context: TenantContext, annotationId: string): Promise<boolean> {
    return this.tables.annotations.delete(key(context.tenantId, annotationId));
  }
}

export class MemoryCollectionStore implements CollectionStore {
  constructor(private readonly tables: MemoryTables) {}

  async listCollections(context: TenantContext): Promise<CollectionRecord[]> {
    return [...this.tables.collections.values()].filter((item) => item.tenantId === context.tenantId).map(copy);
  }

  async saveCollection(context: TenantContext, collection: CollectionRecord): Promise<void> {
    if (collection.tenantId !== context.tenantId) throw new Error("tenant_mismatch");
    this.tables.collections.set(key(context.tenantId, collection.id), copy(collection));
  }

  async deleteCollection(context: TenantContext, collectionId: string): Promise<boolean> {
    return this.tables.collections.delete(key(context.tenantId, collectionId));
  }
}
