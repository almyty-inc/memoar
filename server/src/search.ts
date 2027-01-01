// Compatibility barrel: search is split into lexical backends, embedding /
// semantic providers, and the search + pack services.
export * from "./search/backends.js";
export * from "./search/embeddings.js";
export * from "./search/rerank.js";
export { rerankerFromEnv, warmReranker } from "./search/local-providers.js";
export { embedPassages, embedQuery, type RetrievalEmbeddingProvider } from "./search/onnx-embedding-provider.js";
export * from "./search/search.service.js";
export * from "./search/pack.service.js";
export * from "./search/search.controller.js";
