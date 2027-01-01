import { PotionEmbeddingProvider } from "./potion.js";
import { localEmbeddingProviderFromEnv } from "./local-providers.js";
import { embedQuery, isRetrievalProvider } from "./onnx-embedding-provider.js";
import { StaticEmbeddingProvider } from "./static-provider.js";
import { embeddingKey } from "../store/postgres/passage-embeddings.js";
import { DataSource } from "typeorm";
import type { SessionStore, TenantContext } from "../archive-store.js";
import { excerptAround, words, type SearchCandidate, type SearchFilters } from "./backends.js";
import { hasUnindexedSessions } from "./indexed-tenants.js";
import { passageExcerpt } from "./passages/excerpt.js";
import { parseQuery } from "./passages/terms.js";
import { minimumSimilarity, passageSemantic, SESSION_VECTOR_DIMENSIONS, sessionSemantic, type SemanticHit } from "./passage-semantic.js";
import { unembeddedSessionsSql } from "./session-filters.js";

export interface SemanticSearchProvider {
  search(context: TenantContext, query: string, filters: SearchFilters, limit: number): Promise<SearchCandidate[]>;
}

export class DisabledSemanticSearchProvider implements SemanticSearchProvider {
  search(): Promise<SearchCandidate[]> { return Promise.reject(new Error("semantic_provider_unavailable")); }
}

export interface EmbeddingProvider {
  readonly dimensions: number;
  embed(text: string): Promise<readonly number[]>;
}

export class HttpEmbeddingProvider implements EmbeddingProvider {
  constructor(
    private readonly url: string,
    private readonly apiKey: string,
    private readonly model: string,
    readonly dimensions: number,
  ) {}

  async embed(text: string): Promise<readonly number[]> {
    const response = await fetch(this.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify({ model: this.model, input: text.slice(0, 8000), dimensions: this.dimensions }),
    });
    if (!response.ok) throw new Error(`embedding_provider_http_${response.status}`);
    const payload = await response.json() as { data?: { embedding?: number[] }[] };
    const vector = payload.data?.[0]?.embedding;
    if (!Array.isArray(vector) || vector.length !== this.dimensions) throw new Error("embedding_provider_bad_response");
    return vector;
  }
}

function fnv1a(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export class DeterministicEmbeddingProvider implements EmbeddingProvider {
  constructor(readonly dimensions = 768) {}

  embed(text: string): Promise<readonly number[]> {
    const vector = new Array<number>(this.dimensions).fill(0);
    const tokens = text.toLocaleLowerCase("en-US").match(/[\p{L}\p{N}_-]+/gu) ?? [];
    for (const [index, token] of tokens.entries()) {
      const previous = index > 0 ? tokens[index - 1] : null;
      for (const gram of previous === null ? [token] : [token, `${previous} ${token}`]) {
        const hash = fnv1a(gram);
        const slot = hash % this.dimensions;
        vector[slot] = (vector[slot] ?? 0) + ((hash & 0x10000) === 0 ? 1 : -1);
      }
    }
    let squares = 0;
    for (const component of vector) squares += component * component;
    const norm = Math.sqrt(squares);
    return Promise.resolve(norm > 0 ? vector.map((component) => component / norm) : vector);
  }
}

export function embeddingProviderFromEnv(env: Record<string, string | undefined> = process.env): EmbeddingProvider | null {
  const kind = env.MEMOAR_EMBEDDINGS_PROVIDER ?? "disabled";
  const dimensions = Number(env.MEMOAR_EMBEDDINGS_DIMENSIONS ?? 768);
  if (kind === "potion") {
    if (dimensions !== 768) throw new Error("potion requires vector(768)");
    return new PotionEmbeddingProvider(env.MEMOAR_EMBEDDINGS_DIR ?? "/app/potion");
  }
  if (kind === "deterministic") return new DeterministicEmbeddingProvider(dimensions);
  if (kind === "openai") {
    const apiKey = env.MEMOAR_EMBEDDINGS_API_KEY;
    if (!apiKey) throw new Error("MEMOAR_EMBEDDINGS_API_KEY is required when MEMOAR_EMBEDDINGS_PROVIDER=openai");
    return new HttpEmbeddingProvider(
      env.MEMOAR_EMBEDDINGS_URL ?? "https://api.openai.com/v1/embeddings",
      apiKey,
      env.MEMOAR_EMBEDDINGS_MODEL ?? "text-embedding-3-small",
      dimensions,
    );
  }
  if (kind === "disabled") return null;
  const local = localEmbeddingProviderFromEnv(env);
  if (local) return local;
  throw new Error(`Unknown MEMOAR_EMBEDDINGS_PROVIDER: ${kind}`);
}

export class PostgresVectorSearchProvider implements SemanticSearchProvider {
  constructor(
    private readonly dataSource: DataSource,
    private readonly store: SessionStore,
    private readonly embeddings: EmbeddingProvider,
  ) {}

  async search(context: TenantContext, query: string, filters: SearchFilters, limit: number): Promise<SearchCandidate[]> {
    const vector = await embedQuery(this.embeddings, query);
    if (vector.length !== this.embeddings.dimensions) throw new Error("embedding_dimension_mismatch");
    const literal = `[${vector.join(",")}]`;
    const minimum = minimumSimilarity();
    // ORDER BY in both queries is the distance alone: an HNSW index can only
    // satisfy a single distance ordering, and a tiebreaker made Postgres sort
    // every candidate row instead. Ties are broken by id over the bounded set.
    const rows = await this.dataSource.transaction(async (manager): Promise<SemanticHit[]> => {
      await manager.query("SELECT set_config('memoar.tenant_id', $1, true)", [context.tenantId]);
      const fromPassages = await passageSemantic(manager, context.tenantId, literal, this.embeddings.dimensions, embeddingKey(this.embeddings), filters, limit, minimum);
      // The session-level vectors have the original fixed dimension. A
      // provider of another dimension has only passage vectors.
      if (this.embeddings.dimensions !== SESSION_VECTOR_DIMENSIONS) return fromPassages;
      // Session vectors carry no record of their model, and archives so far
      // were embedded before the local multilingual models existed. A query
      // from one of those models compared with them would rank noise, so
      // they use passages only.
      if (isRetrievalProvider(this.embeddings) || this.embeddings instanceof StaticEmbeddingProvider) return fromPassages;
      if (!await hasUnindexedSessions(manager, context.tenantId, "vectors", unembeddedSessionsSql(SESSION_VECTOR_DIMENSIONS))) return fromPassages;
      const fromSessions = await sessionSemantic(manager, context.tenantId, literal, filters, limit, minimum);
      return [...fromPassages, ...fromSessions]
        .sort((left, right) => right.score - left.score || left.id.localeCompare(right.id))
        .slice(0, limit);
    });
    // No archive statistics on this leg: longer words are taken as the rarer.
    const lexemes = parseQuery(query).terms.flatMap((term) => term.lexemes.map((lexeme) => ({ lexeme, weight: Math.log(1 + [...lexeme].length) })));
    // One batched hydration instead of a query trio per result.
    const hydrated = await this.store.getSessionHeaders(context, rows.map((row) => row.id));
    const sessions = new Map(hydrated.map((session) => [session.id, session]));
    const candidates: SearchCandidate[] = [];
    for (const { id, score, text, ...turns } of rows) {
      const session = sessions.get(id);
      if (!session) continue;
      const highlight = "turnStart" in turns ? passageExcerpt(text ?? session.title, lexemes) : excerptAround(text ?? session.title, words(query));
      candidates.push({ session, score, highlight: highlight || session.title, ...turns });
    }
    return candidates;
  }
}