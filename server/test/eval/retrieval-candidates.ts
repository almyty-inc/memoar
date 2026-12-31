import type { CrossEncoderSpec } from "../../src/search/onnx-cross-encoder.js";
import type { EncoderSpec } from "../../src/search/onnx-encoder.js";

// Candidates for the retrieval evaluation. `dir` is a subdirectory of
// MEMOAR_EVAL_MODELS holding the files listed in `source` at that revision.
// The runner does not verify digests: it measures, it does not serve.

export interface EmbedderCandidate {
  readonly name: string;
  readonly dir: string;
  readonly source: string;
  readonly license: string;
  readonly kind: "static" | "onnx";
  readonly spec?: EncoderSpec;
}

export interface RerankerCandidate {
  readonly name: string;
  readonly dir: string;
  readonly source: string;
  readonly license: string;
  readonly spec: CrossEncoderSpec;
}

const e5 = { pooling: "mean", maxTokens: 512, queryPrefix: "query: ", passagePrefix: "passage: " } as const;

export const EMBEDDERS: readonly EmbedderCandidate[] = [
  { name: "potion-base-8M", dir: "potion8m", source: "minishlab/potion-base-8M@bf8b056", license: "MIT", kind: "static" },
  { name: "potion-multilingual-128M", dir: "potion128m", source: "minishlab/potion-multilingual-128M@73908c3", license: "MIT", kind: "static" },
  { name: "multilingual-e5-small int8", dir: "e5small", source: "Xenova/multilingual-e5-small@761b726", license: "MIT", kind: "onnx", spec: { ...e5, model: "model_quantized.onnx" } },
  { name: "multilingual-e5-base int8", dir: "e5base", source: "Xenova/multilingual-e5-base@1ec9243", license: "MIT", kind: "onnx", spec: { ...e5, model: "model_quantized.onnx" } },
  {
    name: "granite-embedding-107m-multilingual fp32", dir: "granite107", source: "ibm-granite/granite-embedding-107m-multilingual@d6cffd3", license: "Apache-2.0", kind: "onnx",
    spec: { model: "model.onnx", pooling: "cls", hiddenOutput: "logits", maxTokens: 512, queryPrefix: "", passagePrefix: "" },
  },
  {
    name: "snowflake-arctic-embed-m-v2.0 int8", dir: "arctic", source: "Snowflake/snowflake-arctic-embed-m-v2.0@95c2741", license: "Apache-2.0", kind: "onnx",
    spec: { model: "model_quantized.onnx", pooling: "sentence_embedding", maxTokens: 512, queryPrefix: "query: ", passagePrefix: "" },
  },
  {
    name: "embeddinggemma-300m int8", dir: "gemma", source: "onnx-community/embeddinggemma-300m-ONNX@5090578", license: "Gemma Terms of Use", kind: "onnx",
    spec: { model: "model_quantized.onnx", pooling: "sentence_embedding", maxTokens: 512, queryPrefix: "task: search result | query: ", passagePrefix: "title: none | text: " },
  },
  {
    name: "embeddinggemma-300m q4", dir: "gemma", source: "onnx-community/embeddinggemma-300m-ONNX@5090578", license: "Gemma Terms of Use", kind: "onnx",
    spec: { model: "model_q4.onnx", pooling: "sentence_embedding", maxTokens: 512, queryPrefix: "task: search result | query: ", passagePrefix: "title: none | text: " },
  },
  {
    name: "bge-m3 int8", dir: "bgem3", source: "Xenova/bge-m3@4de1325", license: "MIT", kind: "onnx",
    spec: { model: "model_quantized.onnx", pooling: "cls", hiddenOutput: "last_hidden_state", maxTokens: 512, queryPrefix: "", passagePrefix: "" },
  },
  {
    name: "Qwen3-Embedding-0.6B int8", dir: "qwen3", source: "onnx-community/Qwen3-Embedding-0.6B-ONNX@c25a394", license: "Apache-2.0", kind: "onnx",
    spec: {
      model: "model_quantized.onnx", pooling: "last", hiddenOutput: "last_hidden_state", maxTokens: 512, cache: { heads: 8, headDim: 128 },
      queryPrefix: "Instruct: Given a web search query, retrieve relevant passages that answer the query\nQuery:", passagePrefix: "",
    },
  },
];

export const RERANKERS: readonly RerankerCandidate[] = [
  {
    name: "mmarco-mMiniLMv2-L12-H384 int8", dir: "mmarco", source: "cross-encoder/mmarco-mMiniLMv2-L12-H384-v1@1427fd6", license: "Apache-2.0",
    spec: { model: process.arch === "arm64" ? "model_qint8_arm64.onnx" : "model_quint8_avx2.onnx", maxTokens: 512 },
  },
  { name: "gte-multilingual-reranker-base int8", dir: "gterr", source: "onnx-community/gte-multilingual-reranker-base@ee64367", license: "Apache-2.0", spec: { model: "model_quantized.onnx", maxTokens: 512 } },
  { name: "bge-reranker-v2-m3 int8", dir: "bgerr", source: "onnx-community/bge-reranker-v2-m3-ONNX@6f5ff65", license: "Apache-2.0", spec: { model: "model_quantized.onnx", maxTokens: 512 } },
  { name: "jina-reranker-v2-base-multilingual int8", dir: "jinarr", source: "jinaai/jina-reranker-v2-base-multilingual@9cfeff2", license: "CC-BY-NC-4.0 (not usable)", spec: { model: "model_quantized.onnx", maxTokens: 512 } },
];
