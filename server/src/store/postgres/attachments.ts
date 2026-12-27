import { ContentBlockEntity, SessionEntity, SessionIdentityEntity } from "../../entities.js";
import type { TenantContext } from "../context.js";
import { SESSION_LINK } from "../identity-proposal.js";
import type { AttachmentBlock, AttachmentStore } from "../interfaces.js";
import type { RawArtifactRecord } from "../records.js";
import { TenantRunner } from "./runner.js";

interface AttachmentFileRow {
  fileId: string;
  id: string;
  tenantId: string;
  sha256: string;
  size: string;
  objectKey: string;
  source: string;
  sourcePath: string | null;
  capturedAt: Date;
  diagnostic: string | null;
  contentType: string | null;
  fileName: string | null;
}

/** `%` and `_` are wildcards to LIKE. A source name that contains them means them literally. */
function versionedPattern(source: string): string {
  return `${source.replace(/[\\%_]/gu, (character) => `\\${character}`)}@%`;
}

export class PostgresAttachmentStore implements AttachmentStore {
  constructor(private readonly runner: TenantRunner) {}

  async findSessionBlock(context: TenantContext, sessionId: string, blockId: string): Promise<{ sessionId: string; tool: string; block: AttachmentBlock } | null> {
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
      const block = await manager.getRepository(ContentBlockEntity).findOneBy({ id: blockId, tenantId: context.tenantId, sessionId: row.id });
      if (!block) return null;
      return {
        sessionId: row.id,
        tool: row.source.tool,
        block: { kind: block.kind, artifactRef: block.artifactRef, name: block.name, mimeType: block.mimeType },
      };
    });
  }

  async findAttachmentFiles(context: TenantContext, source: string, fileIds: readonly string[]): Promise<Map<string, RawArtifactRecord>> {
    const ids = [...new Set(fileIds.filter((id) => id.length > 0))];
    if (!ids.length) return new Map();
    const rows = await this.runner.inTenant<AttachmentFileRow[]>(context, (manager) => manager.query(
      `SELECT DISTINCT ON (ref.value) ref.value AS "fileId",
              a.id, a."tenantId", a.sha256, a.size, a."objectKey", a.source, a."sourcePath",
              a."capturedAt", a.diagnostic, a."contentType", a."fileName"
         FROM unnest($4::text[]) AS ref(value)
         JOIN raw_artifacts a
           ON a."tenantId" = $1
          AND a.status = 'stored_attachment'
          AND (a.source = $2 OR a.source LIKE $3)
          AND right(a."sourcePath", length(ref.value) + 7) = '/files/' || ref.value
        ORDER BY ref.value, a."capturedAt" DESC, a.id DESC`,
      [context.tenantId, source, versionedPattern(source), ids],
    ));
    return new Map(rows.map(({ fileId, ...row }) => [fileId, {
      ...row,
      // The download needs the bytes, not the sessions they belong to.
      sessionIds: [],
      size: Number(row.size),
      status: "stored_attachment",
      capturedAt: new Date(row.capturedAt).toISOString(),
    }]));
  }
}
