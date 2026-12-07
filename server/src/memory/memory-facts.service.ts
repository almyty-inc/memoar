import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { Annotation } from "../../libs/canonical/src/generated.js";
import type { AnnotationStore, SessionStore, TenantContext } from "../archive-store.js";
import { ARCHIVE_STORE } from "../tokens.js";
import { isMemoryFact, toMemoryFact, type MemoryFact } from "./memory-fact.js";
import type { CreateMemoryFactDto, UpdateMemoryFactDto } from "./memory-facts.dto.js";

/**
 * Facts: the short, durable things worth telling an agent, each cited to the
 * session it came from.
 *
 * They are stored as session notes, because that is what distillation and
 * `save_note` already write. This service is the one place that reads them as
 * a list across sessions and joins each to its session's title and project.
 */
@Injectable()
export class MemoryFactsService {
  constructor(@Inject(ARCHIVE_STORE) private readonly store: AnnotationStore & SessionStore) {}

  async list(context: TenantContext, workspace?: string): Promise<{ items: MemoryFact[] }> {
    const notes = (await this.store.listAnnotations(context)).filter(isMemoryFact);
    const facts = await this.join(context, notes);
    return {
      items: facts
        .filter((fact) => !workspace || fact.workspace === workspace)
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
    };
  }

  async create(context: TenantContext, input: CreateMemoryFactDto): Promise<MemoryFact> {
    const [session] = await this.store.getSessionHeaders(context, [input.sessionId]);
    if (!session) throw new NotFoundException("Session not found");
    const annotation = await this.store.createAnnotation(context, {
      sessionId: input.sessionId,
      kind: "note",
      value: {
        markdown: input.markdown,
        ...(input.topic ? { topic: input.topic } : {}),
        memoryKind: input.kind ?? "fact",
        source: {
          sessionId: input.sessionId,
          ...(input.turnStart !== undefined ? { turnStart: input.turnStart } : {}),
          ...(input.turnEnd !== undefined ? { turnEnd: input.turnEnd } : {}),
        },
        provenance: "manual",
        workspace: session.workspace.path,
      },
    });
    return toMemoryFact(annotation, { title: session.title, workspace: session.workspace.path });
  }

  async update(context: TenantContext, factId: string, input: UpdateMemoryFactDto): Promise<MemoryFact> {
    const current = await this.find(context, factId);
    const updated = await this.store.updateAnnotation(context, factId, {
      ...current.value,
      ...(input.markdown !== undefined ? { markdown: input.markdown } : {}),
      ...(input.topic !== undefined ? { topic: input.topic } : {}),
      ...(input.kind !== undefined ? { memoryKind: input.kind } : {}),
    });
    if (!updated) throw new NotFoundException("Fact not found");
    const [fact] = await this.join(context, [updated]);
    return fact!;
  }

  async remove(context: TenantContext, factId: string): Promise<void> {
    await this.find(context, factId);
    if (!await this.store.deleteAnnotation(context, factId)) throw new NotFoundException("Fact not found");
  }

  /** A fact of this tenant, or 404. A tag or a pin with the same id is not one. */
  private async find(context: TenantContext, factId: string): Promise<Annotation> {
    const annotation = (await this.store.listAnnotations(context)).find((entry) => entry.id === factId);
    if (!annotation || !isMemoryFact(annotation)) throw new NotFoundException("Fact not found");
    return annotation;
  }

  private async join(context: TenantContext, notes: Annotation[]): Promise<MemoryFact[]> {
    const ids = [...new Set(notes.map((note) => note.sessionId))];
    const headers = ids.length ? await this.store.getSessionHeaders(context, ids) : [];
    const sessions = new Map(headers.map((header) => [header.id, { title: header.title, workspace: header.workspace.path }]));
    return notes.map((note) => toMemoryFact(note, sessions.get(note.sessionId)));
  }
}
