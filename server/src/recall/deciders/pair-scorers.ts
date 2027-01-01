import type { EmbeddingProvider } from "../../search/embeddings.js";

/**
 * Scores (query, passage) pairs. The local encoder decider asks every typed
 * question through one of these, so the same decider runs on a cross encoder
 * that reads both texts together or on a bi-encoder that compares vectors.
 */
export interface PairScorer {
  /** Pins the model files behind the scores. Part of every judgment's key. */
  readonly revision: string;
  score(query: string, passages: readonly string[]): Promise<number[]>;
}

export function cosine(left: readonly number[], right: readonly number[]): number {
  let dot = 0;
  let leftSquares = 0;
  let rightSquares = 0;
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    dot += left[index]! * right[index]!;
    leftSquares += left[index]! * left[index]!;
    rightSquares += right[index]! * right[index]!;
  }
  const norm = Math.sqrt(leftSquares) * Math.sqrt(rightSquares);
  return norm > 0 ? dot / norm : 0;
}

/**
 * Caches vectors by text, bounded, so statements and cues embedded once are
 * not embedded again for every span.
 */
export class VectorCache {
  private readonly vectors = new Map<string, Promise<readonly number[]>>();

  constructor(private readonly embedder: EmbeddingProvider, private readonly limit = 50_000) {}

  get(text: string): Promise<readonly number[]> {
    let vector = this.vectors.get(text);
    if (!vector) {
      if (this.vectors.size >= this.limit) this.vectors.delete(this.vectors.keys().next().value!);
      vector = this.embedder.embed(text);
      vector.catch(() => this.vectors.delete(text));
      this.vectors.set(text, vector);
    }
    return vector;
  }
}

/** A bi-encoder as a pair scorer: the cosine of the two vectors. */
export function biEncoderPairs(embedder: EmbeddingProvider, revision: string): PairScorer & { cache: VectorCache } {
  const cache = new VectorCache(embedder);
  return {
    revision,
    cache,
    async score(query, passages) {
      const target = await cache.get(query);
      const vectors = await Promise.all(passages.map((passage) => cache.get(passage)));
      return vectors.map((vector) => cosine(target, vector));
    },
  };
}

/** Anything that scores pairs the way the search reranker's cross encoder does. */
export interface CrossEncoderLike {
  score(query: string, passages: readonly string[]): Promise<number[]>;
}

/** A cross encoder as a pair scorer, in batches so one call never holds every span. */
export function crossEncoderPairs(encoder: CrossEncoderLike, revision: string, batch = 16): PairScorer {
  return {
    revision,
    async score(query, passages) {
      const scores: number[] = [];
      for (let start = 0; start < passages.length; start += batch) {
        scores.push(...await encoder.score(query, passages.slice(start, start + batch)));
      }
      return scores;
    },
  };
}
