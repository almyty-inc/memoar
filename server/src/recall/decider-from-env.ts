import { embeddingProviderFromEnv, type EmbeddingProvider } from "../search/embeddings.js";
import { LOCAL_EMBEDDING_MODELS, LOCAL_RERANKERS } from "../search/local-models.js";
import { readVerified, verifyStreamed } from "../search/model-files.js";
import { OnnxCrossEncoder } from "../search/onnx-cross-encoder.js";
import { LocalOnnxEmbeddingProvider } from "../search/onnx-embedding-provider.js";
import { embeddingKey } from "../store/postgres/passage-embeddings.js";
import { EmbeddingThresholdDecider } from "./deciders/embedding-threshold.js";
import { BI_ENCODER_DEFAULTS, CROSS_ENCODER_DEFAULTS, LocalEncoderDecider } from "./deciders/local-encoder.js";
import { biEncoderPairs, crossEncoderPairs, type PairScorer } from "./deciders/pair-scorers.js";
import { RulesDecider } from "./deciders/rules.js";
import type { Decider } from "./types.js";

type Env = Record<string, string | undefined>;

/**
 * The decider named by MEMOAR_RECALL_DECIDER, or null when recall candidates
 * are off, which is the default.
 *
 * - `local-encoder` reads MEMOAR_RECALL_MODEL, a pinned model id, from the
 *   directory in MEMOAR_RECALL_MODEL_DIR. There is no default directory: the
 *   operator provides the model, every file is checked against its digest,
 *   and nothing is downloaded.
 * - `embedding-threshold` is the baseline. It uses the search embedder.
 * - `rules` is the sandbox decider, for tests and demos only.
 */
export function deciderFromEnv(env: Env = process.env, embedder?: EmbeddingProvider | null): Decider | null {
  const kind = env.MEMOAR_RECALL_DECIDER ?? "disabled";
  if (kind === "disabled") return null;
  if (kind === "rules") return new RulesDecider();
  if (kind === "embedding-threshold") {
    const provider = embedder === undefined ? embeddingProviderFromEnv(env) : embedder;
    if (!provider) throw new Error("MEMOAR_RECALL_DECIDER=embedding-threshold needs MEMOAR_EMBEDDINGS_PROVIDER");
    return new EmbeddingThresholdDecider(provider, embeddingKey(provider));
  }
  if (kind === "local-encoder") return localEncoderFromEnv(env);
  throw new Error(`Unknown MEMOAR_RECALL_DECIDER: ${kind}`);
}

function localEncoderFromEnv(env: Env): Decider {
  const id = env.MEMOAR_RECALL_MODEL ?? "";
  const dir = env.MEMOAR_RECALL_MODEL_DIR;
  if (!dir) throw new Error("MEMOAR_RECALL_DECIDER=local-encoder needs MEMOAR_RECALL_MODEL_DIR, the operator-provided model directory");
  const pairModel = LOCAL_RERANKERS[id];
  if (pairModel) {
    readVerified(dir, "tokenizer.json", pairModel.digests);
    readVerified(dir, "tokenizer_config.json", pairModel.digests);
    return new LocalEncoderDecider(lazyCrossEncoder(dir, id, pairModel.source, pairModel), CROSS_ENCODER_DEFAULTS);
  }
  const encoderModel = LOCAL_EMBEDDING_MODELS[id];
  if (encoderModel) {
    const provider = new LocalOnnxEmbeddingProvider(dir, encoderModel, encoderModel.nativeDimensions);
    return new LocalEncoderDecider(biEncoderPairs(provider, encoderModel.source), BI_ENCODER_DEFAULTS);
  }
  throw new Error(`Unknown MEMOAR_RECALL_MODEL: ${id || "(unset)"}`);
}

/** Loads the cross encoder on first use, after its weights pass their digest. */
function lazyCrossEncoder(dir: string, id: string, revision: string, model: (typeof LOCAL_RERANKERS)[string]): PairScorer {
  let encoder: Promise<OnnxCrossEncoder> | null = null;
  const load = (): Promise<OnnxCrossEncoder> => {
    encoder ??= verifyStreamed(dir, model.spec.model, model.digests).then(() => OnnxCrossEncoder.load(dir, model.spec));
    encoder.catch(() => { encoder = null; });
    return encoder;
  };
  return crossEncoderPairs({ score: async (query, passages) => (await load()).score(query, passages) }, `${id}@${revision}`);
}
