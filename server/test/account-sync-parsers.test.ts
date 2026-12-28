import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import type { Session } from "../libs/canonical/src/generated.js";
import { ParserRegistry, type SessionSeed } from "../libs/parsers/src/index.js";
import { FormatDetector } from "../src/ingest/format-detection.js";
import { sourceLabel } from "../src/source-labels.js";

/**
 * Account sync: conversations the desktop app reads from a person's own
 * ChatGPT and claude.ai accounts, one conversation per artifact, as the site
 * answered. The golden fixtures run in parsers.test.ts and
 * format-detection.test.ts with every other fixture. This holds what they do
 * not: a changed shape keeps its bytes, and the ChatGPT mapping is the export's.
 */
const repository = resolve(process.cwd(), "..");
const fixture = (source: string) => resolve(repository, "contracts/fixtures", source, "2026-12/session-1");

function input(source: string): Buffer {
  return readFileSync(resolve(fixture(source), "input/conversation.json"));
}

function seed(source: string): SessionSeed {
  const session = JSON.parse(readFileSync(resolve(fixture(source), "expected.canonical.json"), "utf8")) as Session;
  return Object.fromEntries(Object.entries(session).filter(([key]) => key !== "turns")) as SessionSeed;
}

const registry = new ParserRegistry();
const bytes = (value: unknown) => new Uint8Array(Buffer.from(JSON.stringify(value)));

describe("account sync parsers", () => {
  it("are neither machine connectors nor upload formats", () => {
    expect(registry.accountFormats()).toEqual([
      "chatgpt-web",
      "claude-web",
      "copilot-web",
      "deepseek-web",
      "gemini-web",
      "grok-web",
      "kimi-web",
      "lechat-web",
      "m365copilot-web",
      "perplexity-web",
      "qwen-web",
      "zai-web",
    ]);
    for (const source of registry.accountFormats()) {
      expect(registry.connectors()).not.toContain(source);
      expect(registry.uploadFormats()).not.toContain(source);
    }
  });

  it("name each service for people", () => {
    expect(sourceLabel("chatgpt-web")).toBe("ChatGPT");
    expect(sourceLabel("claude-web")).toBe("Claude");
    expect(sourceLabel("perplexity-web")).toBe("Perplexity");
    expect(sourceLabel("grok-web")).toBe("Grok");
    expect(sourceLabel("lechat-web")).toBe("Le Chat");
    expect(sourceLabel("deepseek-web")).toBe("DeepSeek");
    expect(sourceLabel("qwen-web")).toBe("Qwen");
    expect(sourceLabel("kimi-web")).toBe("Kimi");
    expect(sourceLabel("zai-web")).toBe("Z.ai");
    expect(sourceLabel("gemini-web")).toBe("Gemini");
    expect(sourceLabel("copilot-web")).toBe("Microsoft Copilot");
    expect(sourceLabel("m365copilot-web")).toBe("Microsoft 365 Copilot");
  });

  it("read a chatgpt.com conversation the way the export parser reads it", () => {
    const raw = input("chatgpt-web");
    const web = registry.parse({ source: "chatgpt-web", version: "2026-12", raw, seed: seed("chatgpt-web") });
    const zip = zipSync({ "conversations.json": strToU8(`[${raw.toString("utf8")}]`) });
    const exported = registry.parse({ source: "chatgpt-export", version: "2026-08", raw: zip, seed: seed("chatgpt-web") });
    expect(web.kind).toBe("parsed");
    expect(exported.kind).toBe("parsed");
    if (web.kind !== "parsed" || exported.kind !== "parsed") return;
    expect(web.sessions[0]!.turns).toEqual(exported.sessions[0]!.turns);
  });

  it.each([
    ["chatgpt-web", { title: "x", items: [] }, "no `mapping`"],
    ["claude-web", { uuid: "x", messages: [] }, "no `chat_messages`"],
    ["chatgpt-web", "not an object", "not a JSON object"],
    ["perplexity-web", { threads: [] }, "no `entries`"],
    ["grok-web", { conversation: {}, messages: [] }, "no `responses`"],
    ["lechat-web", { items: [] }, "not a tRPC batch"],
    ["lechat-web", [{ result: { data: { json: { id: "c" } } } }], "no message `items`"],
    ["gemini-web", { format: "gemini-web", turns: [] }, "no `pages`"],
    ["gemini-web", { format: "gemini-web", pages: [[{ turns: 1 }]] }, "no turn list at 0"],
    ["gemini-web", { format: "gemini-web", pages: [[[["c", "r"], null, null]]] }, "no reply at 3"],
    ["copilot-web", { format: "copilot-web", history: { items: [] } }, "no `history.results`"],
    ["m365copilot-web", { conversationId: "x", chats: [] }, "no `messages`"],
  ])("keeps the bytes and names the change when %s changes shape", (source, body, said) => {
    const raw = bytes(body);
    const result = registry.parse({ source, version: "2026-12", raw, seed: seed(source) });
    expect(result.kind).toBe("unknown");
    if (result.kind !== "unknown") return;
    expect(result.diagnostic).toContain(said);
    expect(result.raw).toBe(raw);
  });

  it("calls a conversation with no message empty, not unreadable", () => {
    const chatgpt = registry.parse({ source: "chatgpt-web", version: "2026-12", raw: bytes({ title: "t", mapping: {} }), seed: seed("chatgpt-web") });
    const claude = registry.parse({ source: "claude-web", version: "2026-12", raw: bytes({ uuid: "u", chat_messages: [] }), seed: seed("claude-web") });
    expect(chatgpt.kind).toBe("empty");
    expect(claude.kind).toBe("empty");
    for (const [source, body] of [
      ["perplexity-web", { entries: [] }],
      ["grok-web", { conversation: null, responses: [] }],
      ["lechat-web", [{ result: { data: { json: { items: [], nextCursor: null } } } }]],
    ] as const) {
      expect(registry.parse({ source, version: "2026-12", raw: bytes(body), seed: seed(source) }).kind).toBe("empty");
    }
    const empties = [
      ["gemini-web", { format: "gemini-web", id: "c_1", pages: [[null, null]] }],
      ["copilot-web", { format: "copilot-web", id: "x", history: { results: [] } }],
      ["m365copilot-web", { conversationId: "x", messages: [{ author: "bot", messageType: "Internal", text: "bookkeeping only" }] }],
    ] as const;
    for (const [source, body] of empties) {
      expect(registry.parse({ source, version: "2026-12", raw: bytes(body), seed: seed(source) }).kind, source).toBe("empty");
    }
  });

  it("reads a perplexity.ai answer from its FINAL step when the thread has no blocks", () => {
    const answer = JSON.stringify({ answer: "An answer kept in the steps.", web_results: [{ name: "A source", url: "https://example.invalid/s" }] });
    const text = JSON.stringify([{ step_type: "INITIAL_QUERY", content: {} }, { step_type: "FINAL", content: { answer } }]);
    const raw = bytes({ entries: [{ uuid: "e", query_str: "A question?", text, created_us: 1764997200000000 }] });
    const result = registry.parse({ source: "perplexity-web", version: "2026-12", raw, seed: seed("perplexity-web") });
    expect(result.kind).toBe("parsed");
    if (result.kind !== "parsed") return;
    const [asked, answered] = result.sessions[0]!.turns;
    expect(asked!.createdAt).toBe("2025-12-06T05:00:00.000Z");
    expect(answered!.blocks.map((block) => block.kind)).toEqual(["text", "tool_result"]);
    expect(answered!.blocks[0]!.text).toBe("An answer kept in the steps.");
    expect(answered!.parentId).toBe(asked!.id);
  });

  it("keeps every grok.com branch and every Le Chat version, each linked to its parent", () => {
    const grok = registry.parse({ source: "grok-web", version: "2026-12", raw: input("grok-web"), seed: seed("grok-web") });
    const lechat = registry.parse({ source: "lechat-web", version: "2026-12", raw: input("lechat-web"), seed: seed("lechat-web") });
    expect(grok.kind).toBe("parsed");
    expect(lechat.kind).toBe("parsed");
    if (grok.kind !== "parsed" || lechat.kind !== "parsed") return;
    for (const turns of [grok.sessions[0]!.turns, lechat.sessions[0]!.turns]) {
      const [question, ...answers] = turns;
      expect(answers).toHaveLength(2);
      for (const answer of answers) expect(answer.parentId).toBe(question!.id);
      expect(new Set(turns.map((turn) => turn.id)).size).toBe(turns.length);
    }
  });

  it("reads Gemini's pages newest first and shows the selected draft", () => {
    const turn = (rid: string, prompt: string, drafts: [string, string][], selected: string, seconds: number) =>
      [["c_1", rid], null, [[prompt]], [drafts.map(([id, text]) => [id, [text]]), null, null, selected], [seconds, 0]];
    const raw = bytes({
      format: "gemini-web", id: "c_1", title: "t", updated: "1765000900.000000000",
      pages: [
        [[turn("r3", "third", [["d3", "third reply"]], "d3", 1765000300)], "next"],
        [[turn("r2", "second", [["d2a", "draft a"], ["d2b", "draft b"]], "d2b", 1765000200), turn("r1", "first", [["d1", "first reply"]], "", 1765000100)]],
      ],
    });
    const result = registry.parse({ source: "gemini-web", version: "2026-12", raw, seed: seed("gemini-web") });
    expect(result.kind).toBe("parsed");
    if (result.kind !== "parsed") return;
    const session = result.sessions[0]!;
    expect(session.turns.map((t) => t.blocks.map((b) => b.text).join())).toEqual(["first", "first reply", "second", "draft b", "third", "third reply"]);
    expect(session.turns[1]!.parentId).toBe(session.turns[0]!.id);
    expect(session.updatedAt).toBe(new Date(1765000900 * 1000).toISOString());
  });

  it("drops Microsoft 365 Copilot's bookkeeping messages and reads card text", () => {
    const raw = bytes({ conversationId: "x", messages: [
      { messageId: "1", author: "user", text: "Question" },
      { messageId: "2", author: "bot", messageType: "InternalSearchQuery", text: "query" },
      { messageId: "3", author: "bot", text: "", adaptiveCards: [{ body: [{ text: "From the card" }] }] },
    ] });
    const result = registry.parse({ source: "m365copilot-web", version: "2026-12", raw, seed: seed("m365copilot-web") });
    expect(result.kind).toBe("parsed");
    if (result.kind !== "parsed") return;
    expect(result.sessions[0]!.turns.map((t) => [t.role, t.blocks[0]!.text])).toEqual([["user", "Question"], ["assistant", "From the card"]]);
  });

  it("keeps every claude.ai branch and links each to its parent", () => {
    const conversation = JSON.parse(input("claude-web").toString("utf8")) as { chat_messages: Record<string, unknown>[] };
    const retry = { ...conversation.chat_messages[1]!, uuid: "1f0e2d3c-4b5a-4c69-8778-96a5b4c3d299", index: 1, content: [{ type: "text", text: "A retried answer." }] };
    conversation.chat_messages.push(retry);
    const result = registry.parse({ source: "claude-web", version: "2026-12", raw: bytes(conversation), seed: seed("claude-web") });
    expect(result.kind).toBe("parsed");
    if (result.kind !== "parsed") return;
    const turns = result.sessions[0]!.turns;
    expect(turns).toHaveLength(5);
    const branch = turns.find((turn) => turn.id === retry.uuid)!;
    expect(branch.parentId).toBe("1f0e2d3c-4b5a-4c69-8778-96a5b4c3d201");
    expect(new Set(turns.flatMap((turn) => turn.blocks.map((block) => block.id))).size)
      .toBe(turns.flatMap((turn) => turn.blocks).length);
  });

  it("reads a message from before content blocks by its text", () => {
    const raw = bytes({ uuid: "u", chat_messages: [{ uuid: "m", sender: "human", text: "An older message.", content: [] }] });
    const result = registry.parse({ source: "claude-web", version: "2026-12", raw, seed: seed("claude-web") });
    expect(result.kind).toBe("parsed");
    if (result.kind !== "parsed") return;
    expect(result.sessions[0]!.turns[0]!.blocks.map((block) => block.text)).toEqual(["An older message."]);
  });

  it("detects a changed shape as an unknown version rather than guessing", () => {
    const detector = new FormatDetector();
    expect(detector.detect("chatgpt-web", input("chatgpt-web"))).toEqual({ source: "chatgpt-web", version: "2026-12" });
    expect(detector.detect("claude-web", input("claude-web"))).toEqual({ source: "claude-web", version: "2026-12" });
    expect(detector.detect("claude-web", bytes({ uuid: "u", turns: [] }))).toEqual({ source: "claude-web", version: "unknown" });
    for (const source of ["perplexity-web", "grok-web", "lechat-web"]) {
      expect(detector.detect(source, input(source))).toEqual({ source, version: "2026-12" });
      expect(detector.detect(source, bytes({ shape: "changed" }))).toEqual({ source, version: "unknown" });
    }
    for (const source of ["gemini-web", "copilot-web", "m365copilot-web"]) {
      expect(detector.detect(source, input(source))).toEqual({ source, version: "2026-12" });
      expect(detector.detect(source, bytes({ turns: [] }))).toEqual({ source, version: "unknown" });
    }
  });

  // DeepSeek, Qwen, Kimi and Z.ai: shapes from open-source exporters, not yet
  // checked against a real account.
  it.each([
    ["deepseek-web", { code: 0, data: { biz_data: { chat_session: {} } } }, "no `data.biz_data.chat_messages`"],
    ["qwen-web", { success: true, data: { chat: { messages: [] } } }, "no `data.chat.history.messages`"],
    ["kimi-web", { chatId: "c", items: [] }, "no `messages`"],
    ["zai-web", { id: "z", chat: { messages: [] } }, "no `chat.history.messages`"],
  ])("keeps the bytes and names the change when %s changes shape", (source, body, said) => {
    const raw = bytes(body);
    const result = registry.parse({ source, version: "2026-12", raw, seed: seed(source) });
    expect(result.kind).toBe("unknown");
    if (result.kind !== "unknown") return;
    expect(result.diagnostic).toContain(said);
    expect(result.raw).toBe(raw);
    expect(new FormatDetector().detect(source, raw)).toEqual({ source, version: "unknown" });
    expect(new FormatDetector().detect(source, input(source))).toEqual({ source, version: "2026-12" });
  });

  it("reads DeepSeek's older flat messages and links a regenerated answer to the same question", () => {
    const result = registry.parse({ source: "deepseek-web", version: "2026-12", raw: input("deepseek-web"), seed: seed("deepseek-web") });
    expect(result.kind).toBe("parsed");
    if (result.kind !== "parsed") return;
    const turns = result.sessions[0]!.turns;
    expect(turns.at(-1)!.blocks.map((block) => block.kind)).toEqual(["thinking", "text"]);
    expect(turns.at(-1)!.parentId).toBe(turns.at(-2)!.parentId);
  });

  it("links a Kimi message past the empty system message to the root", () => {
    const result = registry.parse({ source: "kimi-web", version: "2026-12", raw: input("kimi-web"), seed: seed("kimi-web") });
    expect(result.kind).toBe("parsed");
    if (result.kind !== "parsed") return;
    const turns = result.sessions[0]!.turns;
    expect(turns[0]!.parentId).toBeNull();
    expect(turns.every((turn) => turn.parentId === null || turns.some((other) => other.id === turn.parentId))).toBe(true);
  });

  it("calls a DeepSeek, Qwen, Kimi or Z.ai conversation with no message empty", () => {
    const empty: [string, unknown][] = [
      ["deepseek-web", { code: 0, data: { biz_data: { chat_messages: [] } } }],
      ["qwen-web", { success: true, data: { chat: { history: { messages: {} } } } }],
      ["kimi-web", { chatId: "c", messages: [{ id: "s", role: "system" }] }],
      ["zai-web", { id: "z", chat: { history: { messages: {} } } }],
    ];
    for (const [source, body] of empty) {
      expect(registry.parse({ source, version: "2026-12", raw: bytes(body), seed: seed(source) }).kind).toBe("empty");
    }
  });
});
