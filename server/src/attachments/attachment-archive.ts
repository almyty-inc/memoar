import type { Turn } from "../../libs/canonical/src/generated.js";
import type { AttachmentStore, RawArtifactRecord, TenantContext } from "../archive-store.js";
import { attachmentSourceFor } from "../ingest/attachment-source.js";

/**
 * The stored file for each of a session's attachment file ids.
 *
 * A block's `artifactRef` is the service's own file id. The file is the newest
 * upload under the session's `<service>-file` source whose path ends in
 * `/files/<that id>`. A session from a source without files has none.
 */
export async function attachmentFiles(
  store: Pick<AttachmentStore, "findAttachmentFiles">,
  context: TenantContext,
  tool: string,
  fileIds: readonly string[],
): Promise<Map<string, RawArtifactRecord>> {
  const source = attachmentSourceFor(tool);
  if (!source || fileIds.length === 0) return new Map();
  return store.findAttachmentFiles(context, source, fileIds);
}

/**
 * Turns whose attachment blocks say whether their file was archived.
 *
 * Resolved when the session is read, not when it was parsed: the files arrive
 * on their own uploads, before or after the conversation that names them. One
 * lookup for every block on the page. The parser's own `data` is kept as it is,
 * `referenceOnly` included, and only `archived` is added.
 */
export async function withArchivedAttachments(
  store: Pick<AttachmentStore, "findAttachmentFiles">,
  context: TenantContext,
  tool: string,
  turns: readonly Turn[],
): Promise<Turn[]> {
  const fileIds = turns.flatMap((turn) => turn.blocks.flatMap((block) =>
    block.kind === "attachment" && block.artifactRef ? [block.artifactRef] : []));
  if (!turns.some((turn) => turn.blocks.some((block) => block.kind === "attachment"))) return [...turns];
  const files = await attachmentFiles(store, context, tool, fileIds);
  return turns.map((turn) => ({
    ...turn,
    blocks: turn.blocks.map((block) => block.kind !== "attachment" ? block : {
      ...block,
      data: { ...block.data, archived: block.artifactRef !== undefined && files.has(block.artifactRef) },
    }),
  }));
}
