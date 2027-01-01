import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AnnotationService } from "../src/annotations/annotations.service.js";
import { isResolvable, storedSpan } from "../src/annotations/source-span.js";
import type { ArchivedSession } from "../src/archive-store.js";
import { DevArchiveStore } from "../src/dev-archive-store.js";
import { AnthropicDistillationProvider, DistillationService, type AnthropicClientPort } from "../src/distillation.js";
import { storedTurnText } from "../src/mcp/excerpt.js";
import { MemoryFactsService } from "../src/memory/memory-facts.service.js";
import { DeterministicLexicalBackend, DisabledSemanticSearchProvider, PackService, SearchService } from "../src/search.js";
import { defaultDistillationSettings } from "../src/store/records.js";
import { TEST_CONTEXT, TEST_SESSION } from "./fixtures/archive.js";
import { buildRegistry } from "./mcp-fixture.js";

/**
 * Learnings stay traceable: every note and summary points at turns its
 * session has, whoever wrote it and however. Synthetic data only.
 */
const context = TEST_CONTEXT;
const SESSION_ID = "0191cafe-0000-7000-8000-00000000f001";

function turn(ordinal: number, role: "user" | "assistant", text: string): ArchivedSession["turns"][number] {
  const hex = ordinal.toString(16).padStart(2, "0");
  return {
    id: `0191cafe-0000-7000-8000-0000000f10${hex}`,
    ordinal,
    parentId: null,
    role,
    createdAt: `2026-08-17T09:0${ordinal}:00.000Z`,
    blocks: [
      { id: `0191cafe-0000-7000-8000-0000000f20${hex}`, kind: "text", text },
      { id: `0191cafe-0000-7000-8000-0000000f30${hex}`, kind: "text", text: `Second block of turn ${ordinal}.` },
    ],
  };
}

const SESSION: ArchivedSession = {
  ...structuredClone(TEST_SESSION),
  id: SESSION_ID,
  title: "Choosing a queue for the import worker",
  turns: [
    turn(0, "user", "Which queue should the import worker use?"),
    turn(1, "assistant", "Use the Postgres job table with SKIP LOCKED, it avoids a second broker."),
    turn(2, "user", "What about retries?"),
    turn(3, "assistant", "Retry three times with backoff, then park the job as failed with its error."),
  ],
};

function fakeModel(turnStart: number, turnEnd: number): AnthropicClientPort {
  return {
    createMessage: () => Promise.resolve({
      text: JSON.stringify([{ topic: "queue", kind: "decision", markdown: "Jobs live in Postgres with SKIP LOCKED.", turnStart, turnEnd }]),
      inputTokens: 10, outputTokens: 10, costCents: 1,
    }),
  };
}

async function seeded(): Promise<DevArchiveStore> {
  const store = new DevArchiveStore();
  await store.saveSession(context, TEST_SESSION);
  await store.saveSession(context, SESSION);
  await store.saveDistillationSettings(context, {
    ...defaultDistillationSettings(), enabled: true, monthlyBudgetCents: 100, monthlySpentCents: 0, budgetWindowStartedAt: new Date().toISOString(),
  });
  return store;
}

/** Every stored note and summary, with whether its span resolves against its own session. */
async function unresolvable(store: DevArchiveStore): Promise<string[]> {
  const annotations = (await store.listAnnotations(context)).filter((entry) => entry.kind === "note" || entry.kind === "summary");
  expect(annotations.length).toBeGreaterThan(0);
  const failures: string[] = [];
  for (const annotation of annotations) {
    const session = await store.getSession(context, annotation.sessionId);
    if (!isResolvable(annotation, session ?? undefined)) failures.push(`${annotation.kind} ${annotation.id}: ${JSON.stringify(annotation.value)}`);
  }
  return failures;
}

beforeEach(() => { process.env.MEMOAR_ALLOW_SHARED_DISTILLATION_KEY = "true"; });
afterEach(() => { delete process.env.MEMOAR_ALLOW_SHARED_DISTILLATION_KEY; });

describe("every stored learning has a resolvable source span", () => {
  it("holds for each writer: facts, save_note, add_annotation, summaries, distillation and edits", async () => {
    const store = await seeded();
    const registry = buildRegistry(store);
    const facts = new MemoryFactsService(store);
    const annotations = new AnnotationService(store);

    await facts.create(context, { sessionId: SESSION_ID, markdown: "Facts with a range keep it.", turnStart: 1, turnEnd: 3 });
    await facts.create(context, { sessionId: SESSION_ID, markdown: "Facts without a range cite the session." });
    await registry.call(context, "save_note", { sessionId: SESSION_ID, markdown: "An agent cites turn 3.", turnStart: 3 });
    await registry.call(context, "save_note", { sessionId: SESSION_ID, markdown: "An agent cites nothing in particular." });
    await registry.call(context, "add_annotation", { sessionId: SESSION_ID, kind: "summary", value: { summary: "Postgres queue, three retries." } });
    await registry.call(context, "add_annotation", { sessionId: SESSION_ID, turnId: SESSION.turns[2]!.id, kind: "note", value: { text: "On the retry question." } });
    await annotations.create(context, { sessionId: SESSION_ID, blockId: SESSION.turns[1]!.blocks[1]!.id, kind: "note", value: { markdown: "On one block." } });
    // A model citing turns the session does not have is clamped, not stored as is.
    await new DistillationService(store, new AnthropicDistillationProvider(fakeModel(2, 40))).run(context, SESSION_ID);
    // An edit that sends a value without a span keeps the old one.
    const edited = await annotations.create(context, { sessionId: SESSION_ID, kind: "note", value: { markdown: "Before." }, turnId: SESSION.turns[0]!.id });
    await annotations.update(context, edited.id, { markdown: "After." });

    expect(await unresolvable(store)).toEqual([]);
  });

  it("resolves each writer's hint to the turns it named", async () => {
    const store = await seeded();
    const registry = buildRegistry(store);
    const facts = new MemoryFactsService(store);
    const ranged = await facts.create(context, { sessionId: SESSION_ID, markdown: "Ranged.", turnStart: 1, turnEnd: 2 });
    expect([ranged.turnStart, ranged.turnEnd]).toEqual([1, 2]);
    const whole = await facts.create(context, { sessionId: SESSION_ID, markdown: "Whole." });
    expect([whole.turnStart, whole.turnEnd]).toEqual([0, 3]);
    const saved = await registry.call(context, "save_note", { sessionId: SESSION_ID, markdown: "Agent.", turnStart: 3 }) as { annotation: { value: Record<string, unknown> } };
    expect(saved.annotation.value).toMatchObject({ source: "mcp", span: { sessionId: SESSION_ID, turnStart: 3, turnEnd: 3 } });
    const onBlock = await new AnnotationService(store).create(context, { sessionId: SESSION_ID, blockId: SESSION.turns[1]!.blocks[1]!.id, kind: "note", value: { text: "Block." } });
    expect(storedSpan(onBlock)).toEqual({ sessionId: SESSION_ID, turnStart: 1, turnEnd: 1, blockId: SESSION.turns[1]!.blocks[1]!.id });
    const job = await new DistillationService(store, new AnthropicDistillationProvider(fakeModel(2, 40))).run(context, SESSION_ID);
    const [distilled] = (await store.listAnnotations(context, SESSION_ID)).filter((entry) => (job.noteIds as string[]).includes(entry.id));
    expect(storedSpan(distilled!)).toMatchObject({ turnStart: 2, turnEnd: 3 });
    const exported = await new DistillationService(store, new AnthropicDistillationProvider(fakeModel(0, 0))).exportProjectMemory(context, SESSION.workspace.path, "agents");
    expect(exported.markdown).not.toContain("turns ?");
  });
});

describe("source refs reach search, pack and get_excerpt", () => {
  it("get_excerpt returns the stored turn text of a learning's span unchanged", async () => {
    const store = await seeded();
    const registry = buildRegistry(store);
    const fact = await new MemoryFactsService(store).create(context, { sessionId: SESSION_ID, markdown: "Retries.", turnStart: 2, turnEnd: 3 });
    const excerpt = await registry.call(context, "get_excerpt", { sessionId: fact.sessionId, turnStart: fact.turnStart, turnEnd: fact.turnEnd, maxChars: 20_000 });
    const turns = excerpt.turns as { ordinal: number; text: string; truncated: boolean }[];
    expect(turns.map((entry) => entry.ordinal)).toEqual([2, 3]);
    for (const quoted of turns) {
      const stored = SESSION.turns.find((entry) => entry.ordinal === quoted.ordinal)!;
      expect(quoted.text).toBe(storedTurnText(stored));
      expect(quoted.truncated).toBe(false);
    }
  });

  it("marks the turn the budget cut, and never cites a turn it did not quote", async () => {
    const store = await seeded();
    const excerpt = await buildRegistry(store).call(context, "get_excerpt", { sessionId: SESSION_ID, turnStart: 0, turnEnd: 3, maxChars: 200 });
    const turns = excerpt.turns as { ordinal: number; text: string; truncated: boolean }[];
    expect(excerpt.truncated).toBe(true);
    expect(turns.at(-1)!.ordinal).toBe(excerpt.turnEnd);
    expect(turns.at(-1)!.truncated).toBe(true);
    expect(storedTurnText(SESSION.turns[turns.at(-1)!.ordinal]!).startsWith(turns.at(-1)!.text)).toBe(true);
  });

  it("search note hits and pack evidence carry the learning's span, and pack quotes the original turns", async () => {
    const store = await seeded();
    await new MemoryFactsService(store).create(context, { sessionId: SESSION_ID, markdown: "Backoff policy: three attempts then park.", turnStart: 3, turnEnd: 3 });
    const search = new SearchService(new DeterministicLexicalBackend(store), new DisabledSemanticSearchProvider(), store);
    const body = await search.response(context, "backoff policy", "hybrid", {}, 10);
    const row = (body.items as Record<string, unknown>[]).find((item) => item.id === SESSION_ID)!;
    expect(row.noteHit).toMatchObject({ kind: "note", turnStart: 3, turnEnd: 3 });

    const pack = await new PackService(search, () => new Date("2026-08-19T00:00:00.000Z")).build(context, {
      query: "backoff policy", maxTokens: 2_000, maxEvidence: 4, maxSessions: 4, maxExcerptChars: 2_000, freshnessPolicy: "mixed",
    });
    const [first] = pack.evidence as Record<string, unknown>[];
    expect(first).toMatchObject({ sessionId: SESSION_ID, turnStart: 3, turnEnd: 3, noteKind: "note" });
    expect(first!.excerpt).toBe(`[turn 3] ${storedTurnText(SESSION.turns[3]!)}`);
    expect(pack.markdown).toContain("Backoff policy: three attempts then park.");
  });
});
