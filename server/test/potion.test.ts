import { expect, it } from "vitest";
import { embeddingProviderFromEnv } from "../src/search/embeddings.js";
import { embeddingInput } from "../src/search/evidence.js";
import { TEST_SESSION } from "./fixtures/archive.js";

it("requires the pinned model and compatible dimensions before serving", () => {
  expect(() => embeddingProviderFromEnv({ MEMOAR_EMBEDDINGS_PROVIDER: "potion", MEMOAR_EMBEDDINGS_DIMENSIONS: "256" })).toThrow(/768/);
  expect(() => embeddingProviderFromEnv({ MEMOAR_EMBEDDINGS_PROVIDER: "potion", MEMOAR_EMBEDDINGS_DIR: "./missing-model" })).toThrow(/ENOENT/);
});

it("limits embedding input and excludes setup, thinking and tools", () => {
  const session = structuredClone(TEST_SESSION);
  const first = session.turns[0]!.blocks[0]!;
  first.text = "# AGENTS.md instructions hidden";
  session.turns[1]!.blocks.push({ ...first, kind: "thinking", text: "hidden" }, { ...first, kind: "tool_result", text: "hidden" });
  session.turns.push(...Array.from({ length: 20 }, () => ({ ...session.turns[1]!, blocks: [{ ...first, text: "a".repeat(20000) }] })));
  const text = embeddingInput(session);
  expect(text).toContain("Decision: store");
  expect(text).not.toContain("hidden");
  expect(text).toHaveLength(8000);
});

it.runIf(process.env.MEMOAR_TEST_POTION_DIR)("ranks a paraphrase ahead of unrelated prose with the real local model", async () => {
  const provider = embeddingProviderFromEnv({ MEMOAR_EMBEDDINGS_PROVIDER: "potion", MEMOAR_EMBEDDINGS_DIR: process.env.MEMOAR_TEST_POTION_DIR })!;
  const q = await provider.embed("recover the database after failure");
  const score = (v: readonly number[]) => v.reduce((sum, item, i) => sum + item * q[i]!, 0);
  expect(q).toHaveLength(768);
  expect(Math.hypot(...q)).toBeCloseTo(1);
  expect(score(await provider.embed("restoring PostgreSQL backups"))).toBeGreaterThan(score(await provider.embed("baking sourdough bread")));
  await expect(provider.embed(" ")).rejects.toThrow(/no_usable_tokens/);
});
