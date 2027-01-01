import { describe, expect, it } from "vitest";
import { CandidatePass } from "../src/recall/candidate-pass.js";
import { RulesDecider } from "../src/recall/deciders/rules.js";
import { decodeCursor, encodeCursor, RecallService } from "../src/recall/recall.service.js";
import { DEFAULT_RECALL_SETTINGS, effectiveRecall, mergeRecallSettings, recallSettingsFrom } from "../src/recall/settings.js";
import type { TenantContext } from "../src/store/context.js";
import type { SettingsStore } from "../src/store/interfaces.js";
import { MemoryRecallEventStore } from "../src/store/memory/recall-events.js";
import { MemoryRecallStore, span } from "./helpers/recall-memory-store.js";

const CONTEXT: TenantContext = { tenantId: "0191cafe-0000-7000-8000-0000000000b1", userId: "0191cafe-0000-7000-8000-0000000000b1", scopes: ["*"], authType: "dev" };

async function serviceWith(candidates: MemoryRecallStore): Promise<RecallService> {
  const settings = { getTenantSettings: () => Promise.resolve({ recall: { ...DEFAULT_RECALL_SETTINGS, enabled: true } }) } as unknown as SettingsStore;
  const pass = new CandidatePass(candidates, new RulesDecider());
  const sessions = [
    { id: "own", workspace: { path: "/work/app" }, text: "We decided the queue retries twice.", at: "2026-10-01T00:00:00.000Z" },
    { id: "tree", workspace: { path: "/work/app/.claude/worktrees/x" }, text: "We decided the cache lives in the repo.", at: "2026-10-02T00:00:00.000Z" },
    { id: "chat", workspace: { path: "/memoar/no-workspace" }, text: "We decided the trip starts Monday.", at: "2026-10-03T00:00:00.000Z" },
  ];
  for (const session of sessions) {
    candidates.spans.set(session.id, [span(1, session.text, session.at)]);
    await pass.run(CONTEXT, { id: session.id, redactionStatus: "clear", workspace: session.workspace });
  }
  return new RecallService(settings, { candidates: () => candidates, events: new MemoryRecallEventStore() });
}

describe("recall service", () => {
  it("labels each candidate with the narrowest tier that reaches it", async () => {
    const service = await serviceWith(new MemoryRecallStore());
    const page = await service.listCandidates(CONTEXT, { workspace: "/work/app" });
    expect(page.scope).toBe("archive");
    expect(Object.fromEntries(page.items.map((item) => [item.annotation.sessionId, item.tier]))).toEqual({ own: "workspace", tree: "related", chat: "archive" });
    expect(page.items[0]!.annotation).toMatchObject({ kind: "candidate", value: { role: "decision", stale: false } });
    const narrow = await service.listCandidates(CONTEXT, { workspace: "/work/app", scope: "workspace" });
    expect(narrow.items.map((item) => item.annotation.sessionId)).toEqual(["own"]);
    const chat = await service.listCandidates(CONTEXT, { workspace: "/memoar/no-workspace" });
    expect(chat.items.every((item) => item.tier === "archive")).toBe(true);
  });

  it("pages with a cursor", async () => {
    const service = await serviceWith(new MemoryRecallStore());
    const first = await service.listCandidates(CONTEXT, { workspace: "/work/app", limit: "2" });
    expect(first.items).toHaveLength(2);
    const rest = await service.listCandidates(CONTEXT, { workspace: "/work/app", limit: "2", cursor: first.nextCursor! });
    expect(rest.items).toHaveLength(1);
    expect(rest.nextCursor).toBeNull();
    expect(decodeCursor(encodeCursor("2026-10-01T00:00:00.000Z", "id"))).toEqual({ at: "2026-10-01T00:00:00.000Z", id: "id" });
    expect(decodeCursor("garbage")).toBeUndefined();
  });
});

describe("recall settings", () => {
  it("merges scope field by field and replaces overrides", () => {
    const { settings, problems } = mergeRecallSettings(DEFAULT_RECALL_SETTINGS, {
      enabled: true, scope: { max: "related" }, overrides: [{ workspace: "/work/private", enabled: false }],
    });
    expect(problems).toEqual([]);
    expect(settings.scope).toMatchObject({ max: "related", escalate: true });
    expect(effectiveRecall(settings, null, "/work/private").enabled).toBe(false);
    expect(effectiveRecall(settings, null, "/work/app").enabled).toBe(true);
  });

  it("names every problem and reads old or broken rows as the defaults", () => {
    const { problems } = mergeRecallSettings(DEFAULT_RECALL_SETTINGS, { budgetTokens: 5, decider: "oracle", scope: { max: "galaxy", extra: 1 } });
    expect(problems).toHaveLength(4);
    expect(recallSettingsFrom(null)).toEqual(DEFAULT_RECALL_SETTINGS);
    expect(recallSettingsFrom({ enabled: true }).enabled).toBe(true);
  });
});
