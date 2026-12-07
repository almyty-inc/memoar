import { Inject, Injectable, NotFoundException, Optional } from "@nestjs/common";
import type { Annotation } from "../../libs/canonical/src/generated.js";
import type { AnnotationStore, TenantContext } from "../archive-store.js";
import { AnnotationAuthors } from "../auth/annotation-authors.js";
import { ARCHIVE_STORE } from "../tokens.js";
import type { CreateAnnotationDto } from "./annotations.dto.js";

@Injectable()
export class AnnotationService {
  constructor(
    @Inject(ARCHIVE_STORE) private readonly store: AnnotationStore,
    @Optional() @Inject(AnnotationAuthors) private readonly authors: AnnotationAuthors | null = null,
  ) {}

  async list(context: TenantContext, sessionId?: string): Promise<{ items: Annotation[] }> {
    return { items: await this.store.listAnnotations(context, sessionId) };
  }

  /** The author is the credential's, never the body's: a client cannot write in someone else's name. */
  async create(context: TenantContext, input: CreateAnnotationDto): Promise<Annotation> {
    const author = await this.authors?.of(context);
    return this.store.createAnnotation(context, {
      sessionId: input.sessionId,
      ...(input.turnId ? { turnId: input.turnId } : {}),
      ...(input.blockId ? { blockId: input.blockId } : {}),
      kind: input.kind,
      value: input.value,
      ...(author ? { author } : {}),
    });
  }

  async update(context: TenantContext, id: string, value: Record<string, unknown>): Promise<Annotation> {
    const annotation = await this.store.updateAnnotation(context, id, value);
    if (!annotation) throw new NotFoundException("Annotation not found");
    return annotation;
  }

  async remove(context: TenantContext, id: string): Promise<void> {
    if (!await this.store.deleteAnnotation(context, id)) throw new NotFoundException("Annotation not found");
  }
}
