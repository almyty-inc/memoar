import type { EmbeddingProvider } from "./embeddings.js";
import { readVerified, verifyStreamed } from "./model-files.js";
import { normalize, OnnxTextEncoder } from "./onnx-encoder.js";
import type { LocalEmbeddingModel } from "./local-models.js";

/**
 * Providers that tell queries from passages. Asymmetric models (E5, Gemma,
 * Qwen3) embed each side with its own prompt, and the worker backfills in
 * batches. Plain EmbeddingProviders keep using embed() for both.
 */
export interface RetrievalEmbeddingProvider extends EmbeddingProvider {
  embedQuery(text: string): Promise<readonly number[]>;
  embedPassages(texts: readonly string[]): Promise<(readonly number[])[]>;
}

export function isRetrievalProvider(provider: EmbeddingProvider): provider is RetrievalEmbeddingProvider {
  return typeof (provider as Partial<RetrievalEmbeddingProvider>).embedQuery === "function";
}

/** Query embedding through the query prompt when the provider has one. */
export function embedQuery(provider: EmbeddingProvider, text: string): Promise<readonly number[]> {
  return isRetrievalProvider(provider) ? provider.embedQuery(text) : provider.embed(text);
}

/** Passage embeddings, batched when the provider supports it. */
export async function embedPassages(provider: EmbeddingProvider, texts: readonly string[]): Promise<(readonly number[])[]> {
  if (isRetrievalProvider(provider)) return provider.embedPassages(texts);
  const vectors: (readonly number[])[] = [];
  for (const text of texts) vectors.push(await provider.embed(text));
  return vectors;
}

/**
 * Fits a unit vector into the configured column width. Matryoshka models may
 * be cut to a prefix and renormalized. Narrower vectors are zero padded, which
 * keeps cosine similarity unchanged.
 */
export function fitDimensions(vector: Float32Array, dimensions: number, matryoshka: readonly number[]): number[] {
  if (vector.length > dimensions) {
    if (!matryoshka.includes(dimensions)) throw new Error("embedding_dimensions_unsupported");
    return Array.from(normalize(vector.slice(0, dimensions)));
  }
  const out = new Array<number>(dimensions).fill(0);
  for (let i = 0; i < vector.length; i++) out[i] = vector[i]!;
  return out;
}

/**
 * A pinned local transformer embedder. The constructor checks the tokenizer
 * digests at once, so a wrong directory fails at boot. The ONNX graph is
 * hashed and loaded on first use, off the startup path.
 */
export class LocalOnnxEmbeddingProvider implements RetrievalEmbeddingProvider {
  private encoder: Promise<OnnxTextEncoder> | null = null;

  constructor(
    private readonly dir: string,
    readonly model: LocalEmbeddingModel,
    readonly dimensions: number,
    private readonly batchSize = 8,
  ) {
    if (dimensions < model.nativeDimensions && !model.matryoshka.includes(dimensions)) {
      throw new Error(`${model.id} supports vector(${[model.nativeDimensions, ...model.matryoshka].join("|")}) or wider`);
    }
    readVerified(dir, "tokenizer.json", model.digests);
    readVerified(dir, "tokenizer_config.json", model.digests);
  }

  private load(): Promise<OnnxTextEncoder> {
    this.encoder ??= (async () => {
      for (const file of Object.keys(this.model.digests)) {
        if (file.endsWith(".onnx") || file.endsWith(".onnx_data")) await verifyStreamed(this.dir, file, this.model.digests);
      }
      return OnnxTextEncoder.load(this.dir, this.model.spec);
    })();
    // A failed load (checksum, missing file) is retried on the next call
    // instead of poisoning the provider for the life of the process.
    this.encoder.catch(() => { this.encoder = null; });
    return this.encoder;
  }

  /** Passage-side embedding, the shape stored for sessions and passages. */
  async embed(text: string): Promise<readonly number[]> {
    return (await this.embedPassages([text]))[0]!;
  }

  async embedQuery(text: string): Promise<readonly number[]> {
    const encoder = await this.load();
    const [vector] = await encoder.encode([text.slice(0, 2000)], this.model.spec.queryPrefix);
    return fitDimensions(vector!, this.dimensions, this.model.matryoshka);
  }

  async embedPassages(texts: readonly string[]): Promise<(readonly number[])[]> {
    const encoder = await this.load();
    // Batch texts of similar length together: every row is padded to the
    // longest one in its batch, and padding costs as much as real tokens.
    const order = texts.map((text, index) => ({ text: text.slice(0, 8000), index })).sort((a, b) => a.text.length - b.text.length);
    const vectors = new Array<readonly number[]>(texts.length);
    for (let start = 0; start < order.length; start += this.batchSize) {
      const slice = order.slice(start, start + this.batchSize);
      const encoded = await encoder.encode(slice.map((item) => item.text), this.model.spec.passagePrefix);
      encoded.forEach((vector, row) => { vectors[slice[row]!.index] = fitDimensions(vector, this.dimensions, this.model.matryoshka); });
    }
    return vectors;
  }
}
