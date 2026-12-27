import type { TenantContext } from "../context.js";
import type { AttachmentBlock, AttachmentStore, SessionStore } from "../interfaces.js";
import type { RawArtifactRecord } from "../records.js";
import { copy, key, type MemoryTables } from "./tables.js";

/** The in-memory counterpart of `PostgresAttachmentStore`, same lookup rules. */
export class MemoryAttachmentStore implements AttachmentStore {
  constructor(private readonly tables: MemoryTables, private readonly sessions: Pick<SessionStore, "getSessionPage">) {}

  async findSessionBlock(context: TenantContext, sessionId: string, blockId: string): Promise<{ sessionId: string; tool: string; block: AttachmentBlock } | null> {
    const page = await this.sessions.getSessionPage(context, sessionId, 0, Number.MAX_SAFE_INTEGER);
    if (!page) return null;
    for (const turn of page.turns) {
      const block = turn.blocks.find((candidate) => candidate.id === blockId);
      if (!block) continue;
      return {
        sessionId: page.header.id,
        tool: page.header.source.tool,
        block: { kind: block.kind, artifactRef: block.artifactRef ?? null, name: block.name ?? null, mimeType: block.mimeType ?? null },
      };
    }
    return null;
  }

  findAttachmentFiles(context: TenantContext, source: string, fileIds: readonly string[]): Promise<Map<string, RawArtifactRecord>> {
    const wanted = new Set(fileIds.filter((id) => id.length > 0));
    const found = new Map<string, RawArtifactRecord>();
    const prefix = key(context.tenantId, "");
    for (const [entry, artifact] of this.tables.artifacts) {
      if (!entry.startsWith(prefix) || artifact.status !== "stored_attachment") continue;
      if (artifact.source !== source && !artifact.source.startsWith(`${source}@`)) continue;
      const path = artifact.sourcePath ?? "";
      for (const id of wanted) {
        if (!path.endsWith(`/files/${id}`)) continue;
        const held = found.get(id);
        if (!held || newer(artifact, held)) found.set(id, copy(artifact));
      }
    }
    return Promise.resolve(found);
  }
}

/** Newest first by capture time, then by id, as the Postgres query orders them. */
function newer(candidate: RawArtifactRecord, held: RawArtifactRecord): boolean {
  if (candidate.capturedAt !== held.capturedAt) return candidate.capturedAt > held.capturedAt;
  return candidate.id > held.id;
}
