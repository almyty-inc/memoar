import type { TenantContext } from "../context.js";
import type { PassageEmbedder } from "../interfaces.js";
import { contextHeader, PASSAGE_BUILDER_VERSION } from "../../search/passages/build.js";
import { embedPassages } from "../../search/onnx-embedding-provider.js";
import type { TenantRunner } from "./runner.js";

/** Passages embedded per round: read in one transaction, written in another. */
const EMBED_BATCH = 200;

/**
 * Names the model a vector came from, so a change of provider is noticed and
 * the backfill embeds every passage again. A provider that names its model
 * (the HTTP provider does) is told apart by that, any other by its class.
 */
export function embeddingKey(embedder: PassageEmbedder): string {
  // Local ONNX providers share one class and keep their model as an object
  // with an id, so two of them must be told apart by that id.
  const model = (embedder as { model?: unknown }).model;
  const id = typeof model === "object" && model !== null ? (model as { id?: unknown }).id : model;
  const name = typeof id === "string" && id.length > 0 ? id : embedder.constructor.name;
  return `${name}:${embedder.dimensions}`;
}

interface Pending { header: string; rows: { id: string; text: string }[] }

async function pendingPassages(runner: TenantRunner, context: TenantContext, sessionId: string, key: string): Promise<Pending | null> {
  return runner.inTenant(context, async (manager) => {
    const sessions: { title: string; workspace: { path: string }; source: { tool: string }; createdAt: Date }[] = await manager.query(
      `SELECT title, workspace, source, "capturedCreatedAt" AS "createdAt" FROM sessions WHERE "tenantId" = $1 AND id = $2`,
      [context.tenantId, sessionId]);
    const session = sessions[0];
    if (!session) return null;
    const rows: { id: string; text: string }[] = await manager.query(`
      SELECT id, text FROM session_passages
       WHERE "tenantId" = $1 AND "sessionId" = $2 AND "embeddingKey" IS DISTINCT FROM $3
       ORDER BY ordinal LIMIT $4
    `, [context.tenantId, sessionId, key, EMBED_BATCH]);
    return { header: contextHeader({ ...session, createdAt: new Date(session.createdAt).toISOString() }), rows: rows.map((row) => ({ ...row, id: String(row.id) })) };
  });
}

/**
 * Embeds the passages of a session that have no vector from this provider,
 * each with the line naming its session, as it is indexed.
 *
 * The provider runs between two transactions, never inside one, so a slow
 * model holds no locks. A passage replaced by a save in the meantime is simply
 * not updated, and the next round reads its replacement.
 */
export async function embedSessionPassages(runner: TenantRunner, context: TenantContext, sessionId: string, embedder: PassageEmbedder): Promise<number> {
  const key = embeddingKey(embedder);
  let embedded = 0;
  for (;;) {
    const pending = await pendingPassages(runner, context, sessionId, key);
    if (!pending || pending.rows.length === 0) return embedded;
    // Through the passage prompt, in batches, for providers that have them.
    const fresh = await embedPassages(embedder, pending.rows.map((row) => `${pending.header}\n${row.text}`));
    const vectors: string[] = [];
    for (const vector of fresh) {
      if (vector.length !== embedder.dimensions) throw new Error("embedding_dimension_mismatch");
      vectors.push(`[${vector.join(",")}]`);
    }
    await runner.inTenant(context, (manager) => manager.query(`
      UPDATE session_passages p SET embedding = x.vector::vector, "embeddingDims" = $3, "embeddingKey" = $4
        FROM unnest($1::bigint[], $2::text[]) AS x(id, vector)
       WHERE p.id = x.id AND p."tenantId" = $5
    `, [pending.rows.map((row) => row.id), vectors, embedder.dimensions, key, context.tenantId]));
    embedded += pending.rows.length;
    if (pending.rows.length < EMBED_BATCH) return embedded;
  }
}

/**
 * Sessions whose passages are missing, were built by an older builder, or lack
 * a vector from the current provider. Newest first, so the sessions people
 * search for most are indexed first.
 */
export async function passageBacklog(runner: TenantRunner, context: TenantContext, limit: number, key: string | null): Promise<string[]> {
  return runner.inTenant(context, async (manager) => {
    const rows: { id: string }[] = await manager.query(`
      SELECT s.id FROM sessions s
       WHERE s."tenantId" = $1 AND (
         NOT EXISTS (SELECT 1 FROM session_passages p WHERE p."sessionId" = s.id AND p."builderVersion" = $2)
         OR ($3::text IS NOT NULL AND EXISTS (
           SELECT 1 FROM session_passages p WHERE p."sessionId" = s.id AND p."embeddingKey" IS DISTINCT FROM $3)))
       ORDER BY s."capturedUpdatedAt" DESC, s.id
       LIMIT $4
    `, [context.tenantId, PASSAGE_BUILDER_VERSION, key, limit]);
    return rows.map((row) => row.id);
  });
}
