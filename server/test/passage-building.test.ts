import { describe, expect, it } from "vitest";
import { buildPassages, contextHeader, MOST_PASSAGES, PASSAGE_CHARACTERS, type PassageSource } from "../src/search/passages/build.js";
import { passageExcerpt } from "../src/search/passages/excerpt.js";
import { correctableTerms, fold, identifierParts, indexText, parseQuery } from "../src/search/passages/terms.js";

/** The tsquery fragment of each term of a query. */
const fragments = (query: string): string[] => parseQuery(query).terms.map((term) => term.tsquery);

function session(turns: PassageSource["turns"], title = "Upload once per hour"): PassageSource {
  return { title, summary: "", createdAt: "2026-12-01T10:00:00.000Z", workspace: { path: "/Users/someone/memoar" }, source: { tool: "claude-code" }, turns };
}

describe("passage building", () => {
  it("starts with the title passage and covers every turn of a long session", () => {
    const turns = Array.from({ length: 3000 }, (_, ordinal) => ({
      ordinal, role: ordinal % 2 ? "assistant" : "user",
      blocks: [{ kind: "text", text: ordinal === 2900 ? "the zebracorn decision lives here" : `turn ${ordinal} talks about routine work` }],
    }));
    const passages = buildPassages(session(turns));
    expect(passages[0]).toMatchObject({ ordinal: 0, text: "Upload once per hour" });
    const deep = passages.find((passage) => passage.text.includes("zebracorn"));
    expect(deep).toBeDefined();
    expect(deep!.turnStart).toBeLessThanOrEqual(2900);
    expect(deep!.turnEnd).toBeGreaterThanOrEqual(2900);
    expect(passages.every((passage) => passage.text.length <= PASSAGE_CHARACTERS)).toBe(true);
    expect(passages.map((passage) => passage.ordinal)).toEqual(passages.map((_, index) => index));
  });

  it("leaves out system prompts, setup preambles and harness reminders, and cuts tool output to its head", () => {
    const passages = buildPassages(session([
      { ordinal: 0, role: "system", blocks: [{ kind: "text", text: "You are Codex, a coding agent" }] },
      { ordinal: 1, role: "user", blocks: [
        { kind: "text", text: "<environment_context>cwd=/x</environment_context>" },
        { kind: "text", text: "fix the upload <system-reminder>do not mention this</system-reminder> please" },
      ] },
      { ordinal: 2, role: "assistant", blocks: [{ kind: "tool_result", text: `ERROR head ${"x".repeat(5000)} TAILMARK` }, { kind: "system", text: "compact boundary" }] },
    ]));
    const text = passages.map((passage) => passage.text).join("\n");
    expect(text).not.toContain("You are Codex");
    expect(text).not.toContain("environment_context");
    expect(text).not.toContain("do not mention");
    expect(text).not.toContain("compact boundary");
    expect(text).toContain("fix the upload");
    expect(text).toContain("ERROR head");
    expect(text).not.toContain("TAILMARK");
  });

  it("splits one huge message over several passages and stops at the passage cap", () => {
    const huge = Array.from({ length: 4000 }, (_, index) => `word${index}`).join(" ");
    const passages = buildPassages(session([{ ordinal: 0, role: "user", blocks: [{ kind: "text", text: huge }] }]));
    expect(passages.length).toBeGreaterThan(20);
    expect(passages.at(-1)!.text).toContain("word3999");
    const flood = Array.from({ length: MOST_PASSAGES + 50 }, (_, ordinal) => ({ ordinal, role: "user", blocks: [{ kind: "text", text: "y".repeat(1400) }] }));
    expect(buildPassages(session(flood))).toHaveLength(MOST_PASSAGES);
  });

  it("names the session in a context line without placeholder workspaces", () => {
    expect(contextHeader(session([]))).toBe("Upload once per hour | memoar | Claude Code | 2026-12-01");
    expect(contextHeader({ ...session([]), workspace: { path: "/memoar/no-workspace" } })).toBe("Upload once per hour | Claude Code | 2026-12-01");
  });
});

describe("search terms in every language", () => {
  it("folds case and optional marks the same way on both sides", () => {
    expect(fold("Übergabe GROSSE Größe")).toBe("ubergabe grosse grosse");
    expect(fold("Ёлка")).toBe("елка");
    expect(fold("İstanbul ışık")).toBe("istanbul isik");
    // Devanagari vowel signs are letters, not decoration, and stay.
    expect(fold("हिन्दी")).toBe("हिन्दी");
  });

  it("expands code identifiers into the whole, the joined form and the parts", () => {
    expect(identifierParts("sessionListStats")).toEqual(["session", "list", "stats"]);
    expect(identifierParts("server/src/search/backends.ts")).toEqual(["server", "src", "search", "backends", "ts"]);
    const indexed = indexText("see session_list_stats and sessionListStats in server/src/search/backends.ts on prod-707d57f in #memoar");
    for (const lexeme of ["sessionliststats", "session", "list", "stats", "backends", "serversrcsearchbackendsts", "prod707d57f", "memoar"]) {
      expect(indexed.split(/[^\p{L}\p{N}]+/u)).toContain(lexeme);
    }
    expect(fragments("sessionListStats")).toEqual(["(sessionliststats | (session & list & stats))"]);
    expect(parseQuery("sessionListStats").terms[0]).toMatchObject({ exact: ["sessionliststats"], all: ["session", "list", "stats"] });
  });

  it("indexes Chinese and Japanese as characters and pairs and searches each pair as a term", () => {
    const chinese = indexText("数据库迁移失败");
    expect(chinese).toContain("迁移");
    // A sentence is one run: its pairs are weighed one by one, not all required.
    expect(fragments("迁移失败")).toEqual(["迁移", "移失", "失败"]);
    expect(indexText("データベースの移行")).toContain("移行");
    expect(fragments("移行")).toEqual(["移行"]);
    expect(fragments("猫")).toEqual(["猫"]);
  });

  it("matches Arabic with and without the article, and long words by their stem", () => {
    expect(indexText("قاعدة البيانات").split(" ")).toContain("بيانات");
    expect(fragments("البيانات")).toEqual(["(البيانات | بيانات | البيان:*)"]);
    expect(fragments("данных")).toEqual(["(данных | данны:*)"]);
    expect(fragments("Sitzungen")).toEqual(["(sitzungen | sitzung:*)"]);
    expect(parseQuery("Sitzungen").terms[0]).toMatchObject({ exact: ["sitzungen"], prefix: "sitzung" });
  });

  it("drops no word as common, reads OR, and offers the longest words for spelling correction", () => {
    expect(fragments("die große Sitzung")).toHaveLength(3);
    expect(parseQuery("upload OR resend OR stunde").anyTerm).toBe(true);
    expect(fragments("upload OR resend OR stunde")).toEqual(["(upload | uploa:*)", "(resend | resen:*)", "(stunde | stund:*)"]);
    expect(correctableTerms(parseQuery("resend uplaod x sessionListStats 42abc"))).toEqual(["resend", "uplaod"]);
  });
});

describe("passage excerpts", () => {
  it("quotes around a folded match and maps folded positions back", () => {
    const text = `${"Vorrede ".repeat(60)}Die Straße zur Übergabe ist frei, und dann geht es weiter mit viel mehr Text.`;
    const excerpt = passageExcerpt(text, [{ lexeme: "ubergabe", weight: 1 }], 80);
    expect(excerpt).toContain("Übergabe");
    expect(passageExcerpt("short text", [{ lexeme: "missing", weight: 1 }])).toBe("short text");
  });

  it("quotes where the rare terms stand together, not where a common word first appears", () => {
    const text = `We did the deploy and the tests. ${"Filler about unrelated things. ".repeat(20)}`
      + `The fix: mark ts_match_vq leakproof so the index serves the app role. ${"More filler text here. ".repeat(20)}`;
    const excerpt = passageExcerpt(text, [
      { lexeme: "the", weight: 0.1 }, { lexeme: "leakproof", weight: 9 }, { lexeme: "tsmatchvq", weight: 9 }, { lexeme: "index", weight: 3 },
    ], 120);
    expect(excerpt).toContain("leakproof");
    expect(excerpt).not.toContain("We did the deploy");
  });

  it("matches words at their start only, except in scripts written without spaces", () => {
    expect(passageExcerpt(`${"x ".repeat(200)}unitarian ${"y ".repeat(200)}tar here`, [{ lexeme: "tar", weight: 1 }], 20)).toContain("tar here");
    expect(passageExcerpt(`${"甲".repeat(300)}数据库迁移失败`, [{ lexeme: "迁移", weight: 1 }], 20)).toContain("迁移");
  });
});
