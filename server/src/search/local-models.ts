import type { ModelDigests } from "./model-files.js";
import type { CrossEncoderSpec } from "./onnx-cross-encoder.js";
import type { EncoderSpec } from "./onnx-encoder.js";

// Pinned local models. Each file is checked against its sha256 before use,
// including in mounted directories, and server/Dockerfile downloads the same
// files at the same revisions with the same digests. The evaluation behind
// these choices runs with server/test/eval/run-retrieval-eval.ts.

export interface LocalEmbeddingModel {
  readonly id: string;
  readonly source: string;
  readonly license: string;
  readonly defaultDir: string;
  readonly nativeDimensions: number;
  /** Prefix widths the model was trained to serve (Matryoshka). */
  readonly matryoshka: readonly number[];
  readonly spec: EncoderSpec;
  readonly digests: ModelDigests;
}

export interface LocalRerankerModel {
  readonly id: string;
  readonly source: string;
  readonly license: string;
  readonly defaultDir: string;
  readonly spec: CrossEncoderSpec;
  /**
   * Default MEMOAR_RERANK_DEPTH, from the evaluation in docs/search.md. Ten
   * keeps the first stage as it is without a reranker: fetching thirty per
   * leg changed the fused top ten and cost keyword recall@5 (0.96 to 0.88).
   */
  readonly depth: number;
  readonly digests: ModelDigests;
}

export const LOCAL_EMBEDDING_MODELS: Readonly<Record<string, LocalEmbeddingModel>> = {
  // Google EmbeddingGemma 300M, 4-bit weights. Best multilingual retrieval
  // under 500M parameters on MMTEB, 100+ languages, 768 dimensions natively.
  embeddinggemma: {
    id: "embeddinggemma",
    source: "onnx-community/embeddinggemma-300m-ONNX@5090578d9565bb06545b4552f76e6bc2c93e4a66",
    license: "Gemma Terms of Use",
    defaultDir: "/app/models/embeddinggemma",
    nativeDimensions: 768,
    matryoshka: [512, 256, 128],
    spec: {
      model: "model_q4.onnx",
      pooling: "sentence_embedding",
      maxTokens: 512,
      queryPrefix: "task: search result | query: ",
      passagePrefix: "title: none | text: ",
    },
    digests: {
      "model_q4.onnx": "ad1dfee81a70f7944b9b9d1cc6e48075b832881cf33fab2f2b248be78f3f0043",
      "model_q4.onnx_data": "599962c3143b040de2dd05e5975be3e9091dd067cacc6a8f7186e3203bab9e02",
      "tokenizer.json": "4dda02faaf32bc91031dc8c88457ac272b00c1016cc679757d1c441b248b9c47",
      "tokenizer_config.json": "3ca953eea6c3c9fcda9cf3df22949ff18b216f7c74bd6459230f3f1013953f3a",
    },
  },
  // Snowflake Arctic Embed M v2.0, int8, Apache-2.0, 768 dimensions natively.
  // Recall on par with EmbeddingGemma and slightly faster, but its int8
  // vocabulary table is expanded to F32 at load: about twice the memory.
  "arctic-embed-m-v2": {
    id: "arctic-embed-m-v2",
    source: "Snowflake/snowflake-arctic-embed-m-v2.0@95c2741480856aa9666782eb4afe11959938017f",
    license: "Apache-2.0",
    defaultDir: "/app/models/arctic-embed-m-v2",
    nativeDimensions: 768,
    matryoshka: [256],
    spec: { model: "model_quantized.onnx", pooling: "sentence_embedding", maxTokens: 512, queryPrefix: "query: ", passagePrefix: "" },
    digests: {
      "model_quantized.onnx": "03d923bb1850ebdccb068e2f3abd8aa43fe81c50d07d037ef103fe3d0fb78e3b",
      "tokenizer.json": "f1cc44ad7faaeec47241864835473fd5403f2da94673f3f764a77ebcb0a803ec",
      "tokenizer_config.json": "6f00514620aff01ba8b7291b2394e98daca5be264cb743805232d9ae27494b2a",
    },
  },
  // IBM Granite Embedding 107M multilingual, Apache-2.0, 12 languages
  // trained, XLM-R vocabulary. Four times faster than EmbeddingGemma on CPU.
  "granite-multilingual": {
    id: "granite-multilingual",
    source: "ibm-granite/granite-embedding-107m-multilingual@d6cffd338414d6a1c1f5decfad5fec62eebc90d5",
    license: "Apache-2.0",
    defaultDir: "/app/models/granite-multilingual",
    nativeDimensions: 384,
    matryoshka: [],
    spec: { model: "model.onnx", pooling: "cls", hiddenOutput: "logits", maxTokens: 512, queryPrefix: "", passagePrefix: "" },
    digests: {
      "model.onnx": "387e6f91dce3c651cb3dc06661d74fb1d3947f20ed9c3ecf49d2b3b77086b954",
      "tokenizer.json": "7fc9e475f2ac473f070052d92b0c46ec2b91d9cd672935feb6fd837a65d33f78",
      "tokenizer_config.json": "740c9d63e16f34a7915b4c2be299db105d1fd2e6753f2a981769a353f8902280",
    },
  },
};

export const LOCAL_RERANKERS: Readonly<Record<string, LocalRerankerModel>> = {
  // Alibaba gte-multilingual-reranker-base, int8, Apache-2.0, 70+ languages.
  // The strongest licensed candidate on the evaluation, at about 3.5 times
  // the cost of mMiniLM per pair.
  "gte-multilingual": {
    id: "gte-multilingual",
    source: "onnx-community/gte-multilingual-reranker-base@ee64367e35a2db0da46bb6497e13a18f8bd585cb",
    license: "Apache-2.0",
    defaultDir: "/app/models/gte-multilingual-reranker",
    spec: { model: "model_quantized.onnx", maxTokens: 512 },
    depth: 10,
    digests: {
      "model_quantized.onnx": "ccf51dba7f8aa9205753761cfaa68c55f741792501463a3bf25d7e5bcdac7c35",
      "tokenizer.json": "3ffb37461c391f096759f4a9bbbc329da0f36952f88bab061fcf84940c022e98",
      "tokenizer_config.json": "6f00514620aff01ba8b7291b2394e98daca5be264cb743805232d9ae27494b2a",
    },
  },
  // cross-encoder mmarco-mMiniLMv2-L12-H384, int8, Apache-2.0. The upstream
  // repository publishes one quantized graph per CPU family.
  "mmarco-minilm": {
    id: "mmarco-minilm",
    source: "cross-encoder/mmarco-mMiniLMv2-L12-H384-v1@1427fd652930e4ba29e8149678df786c240d8825",
    license: "Apache-2.0",
    defaultDir: "/app/models/mmarco-minilm",
    spec: { model: process.arch === "arm64" ? "model_qint8_arm64.onnx" : "model_quint8_avx2.onnx", maxTokens: 512 },
    depth: 10,
    digests: {
      "model_qint8_arm64.onnx": "1825907d6c1a9001ff78124780bbde20a614a8c3df3b63409cf3c72c6fe5c8b4",
      "model_quint8_avx2.onnx": "6c2513767fb63d008a4377bef7a7a3555433d9436342bb53e35a3a72ffc52d4b",
      "tokenizer.json": "62c24cdc13d4c9952d63718d6c9fa4c287974249e16b7ade6d5a85e7bbb75626",
      "tokenizer_config.json": "e7fbfbfa6347b4e414c1cee50d142e2c2f9a895dad68b068ae83a8b564c3837e",
    },
  },
};
