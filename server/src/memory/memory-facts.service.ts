import { Inject, Injectable, NotFoundException, Optional } from "@nestjs/common";
import type { Annotation } from "../../libs/canonical/src/generated.js";
import { isNote } from "../annotations/note-text.js";
import type { AnnotationStore, SessionStore, TenantContext } from "../archive-store.js";
import { AnnotationAuthors } from "../auth/annotation-authors.js";
import { ARCHIVE_STORE } from "../tokens.js";
import { toMemoryFact, type FactSession, type MemoryFact } from "./memory-fact.js";
import type { CreateMemoryFactDto, ListMemoryFactsQueryDto, UpdateMemoryFactDto } from "./memory-facts.dto.js";

/**
 * Facts: the short, durable things worth telling an agent, each cited to the
 * session it came from.
 *
 * They are stored as session notes, because that is what distillation and
 * `save_note` already write. This service is the one place that reads them as
 * a list across sessions and joins each to its session's title, project and
 * agent. It lists every note and summary with text, whoever wrote it and
 * however: a note left with `add_annotation` under some other key than
 * `markdown` is a note all the same, and leaving it out of the one place that
 * shows all notes hid it from everyone.
 */
@Injectable()
export class MemoryFactsService {
  constructor(
    @Inject(ARCHIVE_STORE) private readonly store: AnnotationStore & SessionStore,
    @Optional() @Inject(AnnotationAuthors) private readonly authors: AnnotationAuthors | null = null,
  ) {}

  async list(context: TenantContext, filter: ListMemoryFactsQueryDto = {}): Promise<{ items: MemoryFact[] }> {
    const notes = (await this.store.listAnnotations(context)).filter(isNote);
    const facts = await this.join(context, notes);
    return {
      items: facts
        .filter((fact) => !filter.workspace || fact.workspace === filter.workspace)
        .filter((fact) => !filter.agent || fact.source === filter.agent)
        .filter((fact) => matchesAuthor(fact, filter))
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
    };
  }

  async create(context: TenantContext, input: CreateMemoryFactDto): Promise<MemoryFact> {
    const [session] = await this.store.getSessionHeaders(context, [input.sessionId]);
    if (!session) throw new NotFoundException("Session not found");
    const author = await this.authors?.of(context);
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
      ...(author ? { author } : {}),
    });
    return toMemoryFact(annotation, { title: session.title, workspace: session.workspace.path, source: session.source.tool });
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

  /** A note of this tenant, or 404. A tag or a pin with the same id is not one. */
  private async find(context: TenantContext, factId: string): Promise<Annotation> {
    const annotation = (await this.store.listAnnotations(context)).find((entry) => entry.id === factId);
    if (!annotation || !isNote(annotation)) throw new NotFoundException("Fact not found");
    return annotation;
  }

  private async join(context: TenantContext, notes: Annotation[]): Promise<MemoryFact[]> {
    const ids = [...new Set(notes.map((note) => note.sessionId))];
    const headers = ids.length ? await this.store.getSessionHeaders(context, ids) : [];
    const sessions = new Map<string, FactSession>(headers.map((header) => [header.id, {
      title: header.title, workspace: header.workspace.path, source: header.source.tool,
    }]));
    return notes.map((note) => toMemoryFact(note, sessions.get(note.sessionId)));
  }
}

function matchesAuthor(fact: MemoryFact, filter: ListMemoryFactsQueryDto): boolean {
  if (filter.authorKind === "unknown" && fact.author) return false;
  if (filter.authorKind && filter.authorKind !== "unknown" && fact.author?.kind !== filter.authorKind) return false;
  return !filter.authorId || fact.author?.id === filter.authorId;
}
