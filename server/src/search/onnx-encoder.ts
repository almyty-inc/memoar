import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Tokenizer } from "@huggingface/tokenizers";
import type { InferenceSession, Tensor } from "onnxruntime-node";
import { createSession, emptyCache, tokenBatch } from "./onnx-session.js";

export type Pooling = "mean" | "cls" | "last" | "sentence_embedding";

export interface EncoderSpec {
  /** ONNX graph, relative to the model directory. */
  readonly model: string;
  readonly pooling: Pooling;
  /** Name of the token-level output when pooling is not precomputed. */
  readonly hiddenOutput?: string;
  readonly maxTokens: number;
  readonly queryPrefix: string;
  readonly passagePrefix: string;
  /** Set for decoder exports that take an (empty) key/value cache. */
  readonly cache?: { readonly heads: number; readonly headDim: number };
}

export function normalize(vector: Float32Array): Float32Array {
  let squares = 0;
  for (const value of vector) squares += value * value;
  const norm = Math.sqrt(squares);
  if (!norm || !Number.isFinite(norm)) throw new Error("embedding_not_finite");
  for (let i = 0; i < vector.length; i++) vector[i] = vector[i]! / norm;
  return vector;
}

function pool(output: Tensor, pooling: Pooling, lengths: readonly number[]): Float32Array[] {
  const data = output.data as Float32Array;
  const dims = output.dims;
  if (pooling === "sentence_embedding") {
    const hidden = dims[1]!;
    return lengths.map((_, row) => data.slice(row * hidden, (row + 1) * hidden));
  }
  const width = dims[1]!;
  const hidden = dims[2]!;
  return lengths.map((length, row) => {
    const base = row * width * hidden;
    if (pooling === "cls") return data.slice(base, base + hidden);
    if (pooling === "last") return data.slice(base + (length - 1) * hidden, base + length * hidden);
    const sum = new Float32Array(hidden);
    for (let token = 0; token < length; token++) {
      const start = base + token * hidden;
      for (let i = 0; i < hidden; i++) sum[i] = sum[i]! + data[start + i]!;
    }
    for (let i = 0; i < hidden; i++) sum[i] = sum[i]! / length;
    return sum;
  });
}

/**
 * A transformer sentence encoder run in process through ONNX Runtime. Callers
 * verify the model files first. This class only loads and runs them.
 */
export class OnnxTextEncoder {
  private constructor(
    private readonly session: InferenceSession,
    private readonly tokenizer: Tokenizer,
    readonly spec: EncoderSpec,
  ) {}

  static async load(dir: string, spec: EncoderSpec, threads = 1): Promise<OnnxTextEncoder> {
    const tokenizer = new Tokenizer(
      JSON.parse(readFileSync(join(dir, "tokenizer.json"), "utf8")) as object,
      JSON.parse(readFileSync(join(dir, "tokenizer_config.json"), "utf8")) as object,
    );
    return new OnnxTextEncoder(await createSession(join(dir, spec.model), threads), tokenizer, spec);
  }

  /** Unit-length vectors at the model's native width, in input order. */
  async encode(texts: readonly string[], prefix: string): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    const batch = await tokenBatch(this.tokenizer, texts.map((text) => prefix + text), this.spec.maxTokens, this.session.inputNames);
    const cache = this.spec.cache ? await emptyCache(this.session.inputNames, batch.rows, this.spec.cache.heads, this.spec.cache.headDim) : {};
    const outputName = this.spec.pooling === "sentence_embedding" ? "sentence_embedding" : (this.spec.hiddenOutput ?? this.session.outputNames[0]!);
    const results = await this.session.run({ ...batch.inputs, ...cache }, [outputName]);
    return pool(results[outputName]!, this.spec.pooling, batch.lengths).map(normalize);
  }

  tokenCount(text: string): number {
    return this.tokenizer.encode(text).ids.length;
  }

  release(): Promise<void> {
    return this.session.release();
  }
}
