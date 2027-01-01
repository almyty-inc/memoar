import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { obj, startTestApi, str, type TestApi } from "./helpers/http-app.js";

let api: TestApi;
beforeAll(async () => { api = await startTestApi(); }, 30_000);
afterAll(async () => { await api.close(); });

const MACHINE = "0191cafe-0000-7000-8000-0000000000d1";
const event = (overrides: Record<string, unknown> = {}) => ({
  machineId: MACHINE, agent: "synthetic-agent", workspace: "/work/app", branch: "main", cueHash: "a".repeat(64), fired: true,
  abstain: null, firedTier: "related", triedTiers: ["workspace", "related"], requestedScope: null,
  decider: { mechanism: "rules", modelRevision: "rules-1", promptHash: "p" },
  items: [{ candidateId: "0191cafe-0000-7000-8000-0000000000d2", role: "decision", score: 0.8, injected: true, tokens: 90, tier: "related" }],
  injectedTokens: 90, latencyMs: 12, cache: { readTokens: 1000, writeTokens: 90 }, ...overrides,
});

describe("recall over HTTP", () => {
  it("reports what the deployment serves", async () => {
    const response = await api.request("GET", "/capabilities", { token: null });
    expect(obj(response.body, "recall")).toMatchObject({ events: true, feedback: true, scopes: ["workspace", "related", "archive"] });
  });

  it("is off by default, and every route says so", async () => {
    const settings = await api.request("GET", "/settings");
    expect(obj(settings.body, "recall")).toMatchObject({ enabled: false, scope: { max: "archive", escalate: true, requestMax: "archive" } });
    for (const [method, path, body] of [
      ["GET", "/recall/candidates?workspace=%2Fwork%2Fapp", undefined],
      ["GET", "/recall/events", undefined],
      ["POST", "/recall/events", event()],
      ["POST", "/recall/events/0191cafe-0000-7000-8000-0000000000d9/feedback", { verdict: "useful" }],
    ] as const) {
      const response = await api.request(method, path, { body });
      expect(response.status, `${method} ${path}`).toBe(403);
      expect(response.body.code).toBe("recall_disabled");
    }
  });

  it("refuses settings that loosen as the scope widens, naming the problem", async () => {
    const bad = await api.request("PUT", "/settings", { body: { recall: { enabled: true, scope: { minScoreByTier: { workspace: 0.9, related: 0.5, archive: 0.9 } } } } });
    expect(bad.status).toBe(400);
    expect(str(bad.body, "detail")).toContain("minScoreByTier.related");
    expect((await api.request("PUT", "/settings", { body: { recall: { surprise: true } } })).status).toBe(400);
    expect((await api.request("PUT", "/settings", { body: { recall: { overrides: [{ enabled: true }] } } })).status).toBe(400);
  });

  it("serves candidates in the granted scope once recall is on, and keeps web chats to what the account allows", async () => {
    expect((await api.request("PUT", "/settings", { body: { recall: { enabled: true } } })).status).toBe(200);
    const page = await api.request("GET", "/recall/candidates?workspace=%2Fwork%2Fapp&scope=related");
    expect(page.status).toBe(200);
    expect(page.body).toMatchObject({ items: [], scope: "related", nextCursor: null });
    const chat = await api.request("GET", "/recall/candidates?workspace=%2Fmemoar%2Fno-workspace");
    expect(chat.body.scope).toBe("archive");
    await api.request("PUT", "/settings", { body: { recall: { scope: { max: "workspace", requestMax: "related" } } } });
    const capped = await api.request("GET", "/recall/candidates?workspace=%2Fwork%2Fapp&scope=archive");
    expect(capped.body.scope).toBe("related");
    const refused = await api.request("GET", "/recall/candidates?workspace=%2Fmemoar%2Fno-workspace");
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe("recall_scope_not_allowed");
    expect((await api.request("GET", "/recall/candidates?workspace=%2Fwork%2Fapp&scope=everything")).status).toBe(400);
    await api.request("PUT", "/settings", { body: { recall: { scope: { max: "archive", requestMax: "archive" } } } });
  });

  it("records events with the tiers tried, pages them, and keeps feedback", async () => {
    expect((await api.request("POST", "/recall/events", { body: event({ cueHash: "nothex" }) })).status).toBe(400);
    const first = await api.request("POST", "/recall/events", { body: event() });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ firedTier: "related", triedTiers: ["workspace", "related"], feedback: null });
    await api.request("POST", "/recall/events", { body: event({ fired: false, firedTier: null, items: [], injectedTokens: 0, abstain: "nothing_relevant" }) });
    const fired = await api.request("GET", "/recall/events?fired=true");
    expect((fired.body.items as unknown[]).length).toBe(1);
    const page = await api.request("GET", "/recall/events?limit=1");
    expect(page.body.nextCursor).toEqual(expect.any(String));
    const next = await api.request("GET", `/recall/events?limit=1&cursor=${str(page.body, "nextCursor")}`);
    expect((next.body.items as { id: string }[])[0]!.id).not.toBe((page.body.items as { id: string }[])[0]!.id);
    const id = str(first.body, "id");
    expect((await api.request("POST", `/recall/events/${id}/feedback`, { body: { verdict: "useful", candidateId: "0191cafe-0000-7000-8000-0000000000d2" } })).status).toBe(204);
    const listed = await api.request("GET", "/recall/events?fired=true");
    expect((listed.body.items as Record<string, unknown>[])[0]).toMatchObject({ feedback: "useful", feedbackCandidateId: "0191cafe-0000-7000-8000-0000000000d2" });
    expect((await api.request("POST", "/recall/events/0191cafe-0000-7000-8000-0000000000d9/feedback", { body: { verdict: "useful" } })).status).toBe(404);
    expect((await api.request("POST", `/recall/events/${id}/feedback`, { body: { verdict: "meh" } })).status).toBe(400);
  });
});
