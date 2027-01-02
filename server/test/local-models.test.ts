import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Tokenizer } from "@huggingface/tokenizers";
import { describe, expect, it } from "vitest";
import { DeterministicEmbeddingProvider, embeddingProviderFromEnv } from "../src/search/embeddings.js";
import { localEmbeddingProviderFromEnv, rerankerFromEnv, rerankSettingsFromEnv } from "../src/search/local-providers.js";
import { LOCAL_EMBEDDING_MODELS, LOCAL_RERANKERS } from "../src/search/local-models.js";
import { ModelChecksumError, readVerified, verifyStreamed } from "../src/search/model-files.js";
import { embedPassages, embedQuery, fitDimensions, LocalOnnxEmbeddingProvider } from "../src/search/onnx-embedding-provider.js";
import { StaticTokenTable } from "../src/search/static-embeddings.js";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

describe("pinned model files", () => {
  const dir = mkdtempSync(join(tmpdir(), "memoar-model-"));
  writeFileSync(join(dir, "a.json"), "{\"ok\":true}");
  const digests = { "a.json": sha("{\"ok\":true}"), "b.json": sha("other") };

  it("accepts files whose digest matches and rejects others", async () => {
    expect(readVerified(dir, "a.json", digests).toString()).toBe("{\"ok\":true}");
    expect(await verifyStreamed(dir, "a.json", digests)).toBe(join(dir, "a.json"));
    writeFileSync(join(dir, "b.json"), "tampered");
    expect(() => readVerified(dir, "b.json", digests)).toThrow(ModelChecksumError);
    await expect(verifyStreamed(dir, "b.json", digests)).rejects.toThrow(/checksum_mismatch: b.json/);
    expect(() => readVerified(dir, "c.json", digests)).toThrow(/not_pinned/);
    await expect(verifyStreamed(dir, "c.json", digests)).rejects.toThrow(/not_pinned/);
  });
});

describe("local provider selection", () => {
  it("leaves other kinds to the existing factory", () => {
    expect(localEmbeddingProviderFromEnv({ MEMOAR_EMBEDDINGS_PROVIDER: "potion" })).toBeUndefined();
    expect(embeddingProviderFromEnv({ MEMOAR_EMBEDDINGS_PROVIDER: "deterministic" })).toBeInstanceOf(DeterministicEmbeddingProvider);
    expect(() => embeddingProviderFromEnv({ MEMOAR_EMBEDDINGS_PROVIDER: "cursed" })).toThrow(/Unknown/);
  });

  it("requires the pinned files and a supported width before serving", () => {
    const missing = { MEMOAR_EMBEDDINGS_DIR: "./missing-model" };
    expect(() => embeddingProviderFromEnv({ ...missing, MEMOAR_EMBEDDINGS_PROVIDER: "embeddinggemma" })).toThrow(/ENOENT/);
    expect(() => embeddingProviderFromEnv({ ...missing, MEMOAR_EMBEDDINGS_PROVIDER: "granite-multilingual" })).toThrow(/ENOENT/);
    expect(() => embeddingProviderFromEnv({ ...missing, MEMOAR_EMBEDDINGS_PROVIDER: "potion-multilingual" })).toThrow(/ENOENT/);
    expect(() => new LocalOnnxEmbeddingProvider("./missing-model", LOCAL_EMBEDDING_MODELS.embeddinggemma!, 300)).toThrow(/768\|512\|256\|128/);
    expect(() => new LocalOnnxEmbeddingProvider("./missing-model", LOCAL_EMBEDDING_MODELS["granite-multilingual"]!, 256)).toThrow(/384/);
  });

  it("configures rerankers from the environment", () => {
    expect(rerankerFromEnv({})).toBeNull();
    expect(rerankerFromEnv({ MEMOAR_RERANKER: "disabled" })).toBeNull();
    expect(() => rerankerFromEnv({ MEMOAR_RERANKER: "cursed" })).toThrow(/Unknown MEMOAR_RERANKER/);
    expect(() => rerankerFromEnv({ MEMOAR_RERANKER: "gte-multilingual", MEMOAR_RERANKER_DIR: "./missing-model" })).toThrow(/ENOENT/);
    expect(() => rerankerFromEnv({ MEMOAR_RERANKER: "gte-multilingual", MEMOAR_RERANK_DEPTH: "0" })).toThrow(/MEMOAR_RERANK_DEPTH must be a positive integer/);
  });

  it("tunes depth, threads and pair length from the environment, with the model's defaults", () => {
    const gte = LOCAL_RERANKERS["gte-multilingual"]!;
    expect(rerankSettingsFromEnv({}, gte)).toEqual({ budgetMs: 300, depth: 10, threads: 1, maxTokens: 512 });
    expect(rerankSettingsFromEnv({ MEMOAR_RERANK_DEPTH: "30" }, LOCAL_RERANKERS["mmarco-minilm"]!)).toMatchObject({ depth: 30 });
    expect(rerankSettingsFromEnv({
      MEMOAR_RERANK_BUDGET_MS: "650", MEMOAR_RERANK_DEPTH: "15", MEMOAR_RERANK_THREADS: "4", MEMOAR_RERANK_MAX_TOKENS: "128",
    }, gte)).toEqual({ budgetMs: 650, depth: 15, threads: 4, maxTokens: 128 });
    // A pair longer than the model was trained on is never requested.
    expect(rerankSettingsFromEnv({ MEMOAR_RERANK_MAX_TOKENS: "4096" }, gte).maxTokens).toBe(512);
    for (const [name, value] of [["MEMOAR_RERANK_THREADS", "1.5"], ["MEMOAR_RERANK_MAX_TOKENS", "-1"], ["MEMOAR_RERANK_BUDGET_MS", "soon"]] as const) {
      expect(() => rerankSettingsFromEnv({ [name]: value }, gte)).toThrow(new RegExp(`${name} must be a positive`));
    }
  });

  it("pins every file a model loads", () => {
    for (const model of Object.values(LOCAL_EMBEDDING_MODELS)) {
      expect(Object.keys(model.digests)).toEqual(expect.arrayContaining([model.spec.model, "tokenizer.json", "tokenizer_config.json"]));
    }
    for (const model of Object.values(LOCAL_RERANKERS)) {
      expect(Object.keys(model.digests)).toEqual(expect.arrayContaining([model.spec.model, "tokenizer.json", "tokenizer_config.json"]));
    }
    for (const digest of [...Object.values(LOCAL_EMBEDDING_MODELS), ...Object.values(LOCAL_RERANKERS)].flatMap((m) => Object.values(m.digests))) {
      expect(digest).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});

describe("vector width", () => {
  it("pads narrow vectors and cuts Matryoshka vectors to a renormalized prefix", () => {
    expect(fitDimensions(Float32Array.from([0.6, 0.8]), 4, [])).toEqual([expect.closeTo(0.6), expect.closeTo(0.8), 0, 0]);
    const cut = fitDimensions(Float32Array.from([0.5, 0.5, 0.5, 0.5]), 2, [2]);
    expect(cut.map((value) => value * value).reduce((a, b) => a + b)).toBeCloseTo(1);
    expect(() => fitDimensions(Float32Array.from([1, 0, 0]), 2, [])).toThrow(/unsupported/);
  });

  it("falls back to embed() for providers without a query prompt", async () => {
    const provider = new DeterministicEmbeddingProvider(16);
    expect(await embedQuery(provider, "deploy failed")).toEqual(await provider.embed("deploy failed"));
    expect(await embedPassages(provider, ["a", "b"])).toEqual([await provider.embed("a"), await provider.embed("b")]);
  });
});

describe("static token table", () => {
  const vocab = { "[PAD]": 0, "[UNK]": 1, deploy: 2, failed: 3, bread: 4 };
  const tokenizerJson = {
    version: "1.0",
    added_tokens: [{ id: 0, content: "[PAD]", special: true }, { id: 1, content: "[UNK]", special: true }],
    normalizer: null, pre_tokenizer: { type: "Whitespace" }, post_processor: null, decoder: null,
    model: { type: "WordLevel", vocab, unk_token: "[UNK]" },
  };
  const rows = [[9, 9], [9, 9], [1, 0], [1, 0], [0, 1]];
  const header = Buffer.from(JSON.stringify({ embeddings: { dtype: "F32", shape: [5, 2], data_offsets: [0, 40] } }));
  const length = Buffer.alloc(8);
  length.writeBigUInt64LE(BigInt(header.length));
  const weights = Buffer.concat([length, header, Buffer.from(Float32Array.from(rows.flat()).buffer)]);
  const table = new StaticTokenTable(weights, new Tokenizer(tokenizerJson, {}), tokenizerJson);

  it("averages token rows, skips special tokens and normalizes", () => {
    expect(table.width).toBe(2);
    expect(Array.from(table.embed("deploy failed"))).toEqual([1, 0]);
    expect(Array.from(table.embed("bread"))).toEqual([0, 1]);
    expect(() => table.embed("zzz")).toThrow(/no_usable_tokens/);
  });

  it("rejects tensors it cannot read", () => {
    const bad = Buffer.from(JSON.stringify({ embeddings: { dtype: "F16", shape: [5, 2], data_offsets: [0, 20] } }));
    const size = Buffer.alloc(8);
    size.writeBigUInt64LE(BigInt(bad.length));
    expect(() => new StaticTokenTable(Buffer.concat([size, bad, Buffer.alloc(20)]), new Tokenizer(tokenizerJson, {}), tokenizerJson)).toThrow(/unsupported/);
  });
});
