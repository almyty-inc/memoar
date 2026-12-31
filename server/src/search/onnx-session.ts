import type { Tokenizer } from "@huggingface/tokenizers";
import type { InferenceSession, Tensor } from "onnxruntime-node";

type OrtModule = typeof import("onnxruntime-node");

let runtime: Promise<OrtModule> | null = null;

/**
 * The native runtime loads on first use, so deployments that keep the static
 * default never map the ONNX shared library.
 */
export function loadOrt(): Promise<OrtModule> {
  // Official ONNX Runtime builds for Linux and macOS ship 1DS telemetry that
  // uploads to Microsoft and is on by default. The runtime reads this variable
  // once, when it initializes, and it must be set before the library loads.
  // Memoar sends no data to third parties, so it is forced, never left to the
  // environment.
  process.env.ORT_DISABLE_TELEMETRY = "1";
  runtime ??= import("onnxruntime-node");
  return runtime;
}

/**
 * One intra-op and one inter-op thread: API and worker pods get one CPU, and a
 * wider pool only adds context switches there. Inference requests never leave
 * the process.
 */
export async function createSession(path: string, threads = 1): Promise<InferenceSession> {
  const ort = await loadOrt();
  return ort.InferenceSession.create(path, {
    intraOpNumThreads: threads,
    interOpNumThreads: 1,
    executionMode: "sequential",
    graphOptimizationLevel: "all",
    // The arena keeps the largest batch's activations for the life of the
    // process. Within a 2 GiB pod that memory is worth more than the
    // allocation time it saves.
    enableCpuMemArena: process.env.MEMOAR_ONNX_MEM_ARENA === "1",
  });
}

export interface TokenBatch {
  readonly rows: number;
  readonly width: number;
  readonly lengths: readonly number[];
  readonly inputs: Record<string, Tensor>;
}

/** Tokenizes texts, or text pairs, into one right-padded int64 batch. */
export async function tokenBatch(
  tokenizer: Tokenizer,
  texts: readonly string[],
  maxTokens: number,
  inputNames: readonly string[],
  pairs?: readonly string[],
): Promise<TokenBatch> {
  const ort = await loadOrt();
  const encoded = texts.map((text, index) => tokenizer.encode(text, {
    text_pair: pairs?.[index] ?? null,
    truncation: pairs ? "only_second" : true,
    max_length: maxTokens,
    return_token_type_ids: true,
  }));
  const width = Math.max(1, ...encoded.map((item) => item.ids.length));
  const size = texts.length * width;
  const ids = new BigInt64Array(size);
  const mask = new BigInt64Array(size);
  const types = new BigInt64Array(size);
  const positions = new BigInt64Array(size);
  encoded.forEach((item, row) => {
    item.ids.forEach((id, column) => {
      const at = row * width + column;
      ids[at] = BigInt(id);
      mask[at] = 1n;
      types[at] = BigInt(item.token_type_ids[column] ?? 0);
      positions[at] = BigInt(column);
    });
  });
  const shape = [texts.length, width];
  const available: Record<string, Tensor> = {
    input_ids: new ort.Tensor("int64", ids, shape),
    attention_mask: new ort.Tensor("int64", mask, shape),
    token_type_ids: new ort.Tensor("int64", types, shape),
    position_ids: new ort.Tensor("int64", positions, shape),
  };
  const inputs: Record<string, Tensor> = {};
  for (const name of inputNames) {
    const tensor = available[name];
    if (tensor) inputs[name] = tensor;
  }
  return { rows: texts.length, width, lengths: encoded.map((item) => item.ids.length), inputs };
}

/** Decoder exports expect a key/value cache input even when it is empty. */
export async function emptyCache(inputNames: readonly string[], rows: number, heads: number, headDim: number): Promise<Record<string, Tensor>> {
  const ort = await loadOrt();
  const cache: Record<string, Tensor> = {};
  for (const name of inputNames) {
    if (name.startsWith("past_key_values.")) cache[name] = new ort.Tensor("float32", new Float32Array(0), [rows, heads, 0, headDim]);
  }
  return cache;
}
