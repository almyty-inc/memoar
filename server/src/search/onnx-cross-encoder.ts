import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Tokenizer } from "@huggingface/tokenizers";
import type { InferenceSession } from "onnxruntime-node";
import { createSession, tokenBatch } from "./onnx-session.js";

export interface CrossEncoderSpec {
  readonly model: string;
  /** Query plus passage, special tokens included. */
  readonly maxTokens: number;
}

function sigmoid(value: number): number {
  return 1 / (1 + Math.exp(-value));
}

/**
 * Scores query and passage pairs with a sequence-classification cross encoder.
 * Higher means more relevant. Scores are in (0, 1).
 */
export class OnnxCrossEncoder {
  private constructor(
    private readonly session: InferenceSession,
    private readonly tokenizer: Tokenizer,
    readonly spec: CrossEncoderSpec,
  ) {}

  static async load(dir: string, spec: CrossEncoderSpec, threads = 1): Promise<OnnxCrossEncoder> {
    const tokenizer = new Tokenizer(
      JSON.parse(readFileSync(join(dir, "tokenizer.json"), "utf8")) as object,
      JSON.parse(readFileSync(join(dir, "tokenizer_config.json"), "utf8")) as object,
    );
    return new OnnxCrossEncoder(await createSession(join(dir, spec.model), threads), tokenizer, spec);
  }

  /**
   * maxTokens caps each pair. Cost grows with it, so a caller with a tight
   * budget can score an excerpt around the match instead of a whole passage.
   */
  async score(query: string, passages: readonly string[], maxTokens = this.spec.maxTokens): Promise<number[]> {
    if (passages.length === 0) return [];
    const queries = passages.map(() => query);
    const batch = await tokenBatch(this.tokenizer, queries, Math.min(maxTokens, this.spec.maxTokens), this.session.inputNames, passages);
    const output = (await this.session.run(batch.inputs))[this.session.outputNames[0]!]!;
    const data = output.data as Float32Array;
    const columns = output.dims[1] ?? 1;
    // Single-logit heads are relevance logits. Two-logit heads are
    // [irrelevant, relevant], so the margin is the relevance logit.
    return passages.map((_, row) => sigmoid(columns === 1 ? data[row]! : data[row * columns + 1]! - data[row * columns]!));
  }

  release(): Promise<void> {
    return this.session.release();
  }
}
