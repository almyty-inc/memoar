import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TenantContext } from "../src/archive-store.js";
import { DevArchiveStore } from "../src/dev-archive-store.js";
import { AnthropicDistillationProvider, DisabledDistillationProvider, type AnthropicClientPort } from "../src/distillation.js";
import { DistillationProposalsService } from "../src/distillation-proposals.service.js";
import { defaultDistillationSettings } from "../src/store/records.js";
import { TEST_CONTEXT, TEST_SESSION } from "./fixtures/archive.js";

const context: TenantContext = TEST_CONTEXT;

function fakeClient(seen: string[]): AnthropicClientPort {
  return {
    createMessage(input) {
      seen.push(input.prompt);
      return Promise.resolve({
        text: JSON.stringify([{ topic: "raw artifacts", kind: "decision", markdown: "Keep raw bytes.", turnStart: 0, turnEnd: 1 }]),
        inputTokens: 10,
        outputTokens: 10,
        costCents: 2,
      });
    },
  };
}

async function store(enabled: boolean): Promise<DevArchiveStore> {
  const archive = new DevArchiveStore();
  await archive.saveSession(context, TEST_SESSION);
  await archive.saveDistillationSettings(context, {
    ...defaultDistillationSettings(),
    enabled,
    monthlyBudgetCents: 100,
    monthlySpentCents: 0,
    budgetWindowStartedAt: new Date().toISOString(),
  });
  return archive;
}

beforeEach(() => { process.env.MEMOAR_ALLOW_SHARED_DISTILLATION_KEY = "true"; });
afterEach(() => { delete process.env.MEMOAR_ALLOW_SHARED_DISTILLATION_KEY; });

describe("proposing facts from one session", () => {
  it("returns drafts, saves nothing and spends the budget", async () => {
    const archive = await store(true);
    const service = new DistillationProposalsService(archive, new AnthropicDistillationProvider(fakeClient([])));
    const proposal = await service.propose(context, TEST_SESSION.id, {});
    expect(proposal.facts).toEqual([{ topic: "raw artifacts", kind: "decision", markdown: "Keep raw bytes.", turnStart: 0, turnEnd: 1 }]);
    expect(proposal.costCents).toBe(2);
    expect(proposal.remainingCents).toBe(98);
    expect(await archive.listAnnotations(context, TEST_SESSION.id)).toEqual([]);
  });

  it("reads only the turns asked for", async () => {
    const seen: string[] = [];
    const service = new DistillationProposalsService(await store(true), new AnthropicDistillationProvider(fakeClient(seen)));
    await service.propose(context, TEST_SESSION.id, { turnStart: 1, turnEnd: 1 });
    const sent = JSON.parse(seen[0] ?? "{}") as { turns: { ordinal: number }[] };
    expect(sent.turns.map((turn) => turn.ordinal)).toEqual([1]);
  });

  it("says when distillation is off, and when no provider is configured", async () => {
    const off = new DistillationProposalsService(await store(false), new AnthropicDistillationProvider(fakeClient([])));
    await expect(off.propose(context, TEST_SESSION.id, {})).rejects.toMatchObject({ response: { code: "distillation_not_opted_in" } });

    const none = new DistillationProposalsService(await store(true), new DisabledDistillationProvider());
    await expect(none.propose(context, TEST_SESSION.id, {})).rejects.toMatchObject({ response: { code: "distillation_provider_unconfigured" } });
  });

  it("proposes with the provider the account chose, not only Anthropic", async () => {
    delete process.env.MEMOAR_ALLOW_SHARED_DISTILLATION_KEY;
    process.env.MEMOAR_DISTILLATION_ALLOW_PRIVATE_BASE_URLS = "true";
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() => Promise.resolve(new Response(JSON.stringify({
      choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify({ notes: [{ topic: "raw artifacts", kind: "decision", markdown: "Keep raw bytes.", turnStart: 0, turnEnd: 1 }] }) }, finish_reason: "stop" }],
      usage: { prompt_tokens: 100, completion_tokens: 10 },
    }), { status: 200, headers: { "content-type": "application/json" } })));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const archive = await store(true);
      await archive.saveDistillationSettings(context, { ...await archive.getDistillationSettings(context), provider: "ollama", model: "llama3" });
      const service = new DistillationProposalsService(archive, new DisabledDistillationProvider());
      const proposal = await service.propose(context, TEST_SESSION.id, {});
      expect(proposal.facts.map((fact) => fact.markdown)).toEqual(["Keep raw bytes."]);
      expect(String(fetchMock.mock.calls[0]?.[0])).toContain("localhost:11434");
    } finally {
      vi.unstubAllGlobals();
      delete process.env.MEMOAR_DISTILLATION_ALLOW_PRIVATE_BASE_URLS;
    }
  });

  it("says which configured provider cannot be used", async () => {
    delete process.env.MEMOAR_ALLOW_SHARED_DISTILLATION_KEY;
    const archive = await store(true);
    // A provider that needs a key, saved without one, falls back to nothing.
    await archive.saveDistillationSettings(context, { ...await archive.getDistillationSettings(context), provider: "openai", sealedApiKey: null });
    const service = new DistillationProposalsService(archive, new AnthropicDistillationProvider(fakeClient([])));
    await expect(service.propose(context, TEST_SESSION.id, {})).rejects.toMatchObject({
      response: { code: "distillation_provider_unconfigured", detail: expect.stringContaining("openai") as unknown },
    });
  });

  it("refuses a session that does not exist", async () => {
    const service = new DistillationProposalsService(await store(true), new AnthropicDistillationProvider(fakeClient([])));
    await expect(service.propose(context, "0191cafe-0000-7000-8000-00000000ffff", {})).rejects.toMatchObject({ status: 404 });
  });
});
