import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { embeddingProviderFromEnv } from "../src/search/embeddings.js";
import { rerankerFromEnv, warmReranker } from "../src/search/local-providers.js";
import { embedQuery } from "../src/search/onnx-embedding-provider.js";

// Runs only with real model directories: MEMOAR_TEST_LOCAL_MODELS holds
// embeddinggemma/ and mmarco-minilm/ as the image lays them out, plus
// potion-multilingual/ and, for its test, gte-multilingual-reranker/.
const root = process.env.MEMOAR_TEST_LOCAL_MODELS;
const dot = (a: readonly number[], b: readonly number[]) => a.reduce((sum, value, i) => sum + value * b[i]!, 0);

it.runIf(root)("matches a question to a passage in another language with the real embedder", async () => {
  const provider = embeddingProviderFromEnv({
    MEMOAR_EMBEDDINGS_PROVIDER: "embeddinggemma",
    MEMOAR_EMBEDDINGS_DIR: join(root!, "embeddinggemma"),
  })!;
  const query = await embedQuery(provider, "¿Por qué el pod del worker se reinicia por falta de memoria?");
  const [oom, bread] = await Promise.all([
    provider.embed("Der Worker-Pod wurde mit OOMKilled beendet, Exit Code 137. Wir setzen --max-old-space-size=1536."),
    provider.embed("面包需要发酵十二个小时，然后在二百五十度下烘烤。"),
  ]);
  expect(query).toHaveLength(768);
  expect(Math.hypot(...query)).toBeCloseTo(1);
  expect(dot(query, oom)).toBeGreaterThan(dot(query, bread));
}, 120_000);

it.runIf(root)("serves the multilingual static model across languages", async () => {
  const provider = embeddingProviderFromEnv({
    MEMOAR_EMBEDDINGS_PROVIDER: "potion-multilingual",
    MEMOAR_EMBEDDINGS_DIR: join(root!, "potion-multilingual"),
  })!;
  const query = await provider.embed("Почему нужно восстановить базу данных из резервной копии?");
  expect(query).toHaveLength(768);
  expect(Math.hypot(...query)).toBeCloseTo(1);
  expect(dot(query, await provider.embed("Restoring PostgreSQL backups with pg_restore"))).toBeGreaterThan(dot(query, await provider.embed("烤面包需要发酵")));
  await expect(provider.embed(" ")).rejects.toThrow(/no_usable_tokens/);
});

it.runIf(root)("reranks with the real cross encoder inside its budget", async () => {
  const reranker = rerankerFromEnv({
    MEMOAR_RERANKER: "mmarco-minilm",
    MEMOAR_RERANKER_DIR: join(root!, "mmarco-minilm"),
    MEMOAR_RERANK_BUDGET_MS: "5000",
  })!;
  await warmReranker(reranker);
  const outcome = await reranker.rerank("nginx 413 Request Entity Too Large beim Upload", [
    { id: "bread", text: "Sourdough needs twelve hours of proofing." },
    { id: "nginx", text: "Büyük dosya yüklemeleri nginx tarafında 413 hatasıyla reddediliyordu, client_max_body_size 100m ayarladık." },
    { id: "jwt", text: "JsonWebTokenError: jwt not active, allow 30 seconds of clock tolerance." },
  ]);
  expect(outcome.order[0]).toBe("nginx");
  expect(outcome.scored).toBe(3);
  expect(reranker.pairCostMs).toBeGreaterThan(0);
}, 120_000);

it.runIf(root && existsSync(join(root, "gte-multilingual-reranker")))("reranks with gte-multilingual on two threads and short pairs", async () => {
  const reranker = rerankerFromEnv({
    MEMOAR_RERANKER: "gte-multilingual",
    MEMOAR_RERANKER_DIR: join(root!, "gte-multilingual-reranker"),
    MEMOAR_RERANK_BUDGET_MS: "5000",
    MEMOAR_RERANK_THREADS: "2",
    MEMOAR_RERANK_MAX_TOKENS: "128",
  })!;
  expect(reranker.depth).toBe(10);
  await warmReranker(reranker);
  const outcome = await reranker.rerank("Warum startet der Worker-Pod wegen Speichermangel neu?", [
    { id: "bread", text: "Sourdough needs twelve hours of proofing." },
    { id: "oom", text: "The worker pod was OOMKilled with exit code 137, so we set --max-old-space-size=1536." },
    { id: "jwt", text: "JsonWebTokenError: jwt not active, allow 30 seconds of clock tolerance." },
  ]);
  expect(outcome.order[0]).toBe("oom");
  expect(outcome.scored).toBe(3);
}, 120_000);
