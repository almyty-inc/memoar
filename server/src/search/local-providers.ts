import type { EmbeddingProvider } from "./embeddings.js";
import { readVerified, verifyStreamed } from "./model-files.js";
import { OnnxCrossEncoder } from "./onnx-cross-encoder.js";
import { LocalOnnxEmbeddingProvider } from "./onnx-embedding-provider.js";
import { LOCAL_EMBEDDING_MODELS, LOCAL_RERANKERS, type LocalRerankerModel } from "./local-models.js";
import { BudgetedReranker } from "./rerank.js";
import { POTION_MULTILINGUAL_DIGESTS, StaticEmbeddingProvider } from "./static-provider.js";

type Env = Record<string, string | undefined>;

/**
 * Local transformer embedders selected by MEMOAR_EMBEDDINGS_PROVIDER. Returns
 * undefined for kinds this module does not own, so the caller keeps its own
 * potion, openai, deterministic and disabled handling.
 */
export function localEmbeddingProviderFromEnv(env: Env = process.env): EmbeddingProvider | undefined {
  const kind = env.MEMOAR_EMBEDDINGS_PROVIDER ?? "";
  const dimensions = Number(env.MEMOAR_EMBEDDINGS_DIMENSIONS ?? 768);
  if (kind === "potion-multilingual") {
    return new StaticEmbeddingProvider(env.MEMOAR_EMBEDDINGS_DIR ?? "/app/models/potion-multilingual", POTION_MULTILINGUAL_DIGESTS, dimensions);
  }
  const model = LOCAL_EMBEDDING_MODELS[kind];
  if (!model) return undefined;
  const batch = Number(env.MEMOAR_EMBEDDINGS_BATCH ?? 8);
  return new LocalOnnxEmbeddingProvider(env.MEMOAR_EMBEDDINGS_DIR ?? model.defaultDir, model, dimensions, batch);
}

function positive(env: Env, name: string, fallback: number, integer: boolean): number {
  const value = Number(env[name] ?? fallback);
  if (!Number.isFinite(value) || value <= 0 || (integer && !Number.isInteger(value))) {
    throw new Error(`${name} must be a positive ${integer ? "integer" : "number"}`);
  }
  return value;
}

export interface RerankSettings {
  readonly budgetMs: number;
  readonly depth: number;
  readonly threads: number;
  readonly maxTokens: number;
}

/**
 * MEMOAR_RERANK_BUDGET_MS caps one rerank call (default 300).
 * MEMOAR_RERANK_DEPTH sets how many leading results it may reorder and
 * MEMOAR_RERANK_MAX_TOKENS caps each query and passage pair, both defaulting
 * to the model's values. MEMOAR_RERANK_THREADS sets ONNX Runtime's intra-op
 * threads (default 1), which only helps with as many CPUs in the pod.
 */
export function rerankSettingsFromEnv(env: Env, model: LocalRerankerModel): RerankSettings {
  return {
    budgetMs: positive(env, "MEMOAR_RERANK_BUDGET_MS", 300, false),
    depth: positive(env, "MEMOAR_RERANK_DEPTH", model.depth, true),
    threads: positive(env, "MEMOAR_RERANK_THREADS", 1, true),
    maxTokens: Math.min(positive(env, "MEMOAR_RERANK_MAX_TOKENS", model.spec.maxTokens, true), model.spec.maxTokens),
  };
}

/**
 * The reranker named by MEMOAR_RERANKER, or null when it is unset or
 * "disabled", tuned by rerankSettingsFromEnv.
 */
export function rerankerFromEnv(env: Env = process.env): BudgetedReranker | null {
  const kind = env.MEMOAR_RERANKER ?? "disabled";
  if (kind === "disabled") return null;
  const model = LOCAL_RERANKERS[kind];
  if (!model) throw new Error(`Unknown MEMOAR_RERANKER: ${kind}`);
  const { budgetMs, depth, threads, maxTokens } = rerankSettingsFromEnv(env, model);
  const dir = env.MEMOAR_RERANKER_DIR ?? model.defaultDir;
  readVerified(dir, "tokenizer.json", model.digests);
  readVerified(dir, "tokenizer_config.json", model.digests);
  let encoder: Promise<OnnxCrossEncoder> | null = null;
  const load = () => {
    encoder ??= verifyStreamed(dir, model.spec.model, model.digests).then(() => OnnxCrossEncoder.load(dir, { ...model.spec, maxTokens }, threads));
    encoder.catch(() => { encoder = null; });
    return encoder;
  };
  return new BudgetedReranker(kind, async (query, passages) => (await load()).score(query, passages), { budgetMs, load, depth });
}

/**
 * Loads a reranker and measures one call, so searches start with the model in
 * memory and a learned pair cost. Until this resolves, searches skip
 * reranking instead of waiting.
 */
export async function warmReranker(reranker: BudgetedReranker): Promise<void> {
  await reranker.warm();
  const sample = "Deploy failed: the worker pod was OOMKilled while backfilling passage embeddings.";
  await reranker.rerank("why did the worker run out of memory", ["a", "b", "c", "d", "e", "f"].map((id) => ({ id, text: sample })));
}
