import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emailWindows, maskRuns, redactText, type RedactionConfig } from "../src/mask/redact.js";

const repo = join(import.meta.dirname, "../../..");
const json = (path: string): unknown => JSON.parse(readFileSync(join(repo, path), "utf8"));

interface GoldenCase { name: string; masks: string[]; text: string; masked: string; count: number }
interface CorpusCase { name: string; parts: (string | { repeat: string; times: number })[]; masked?: string; count: number; json?: boolean }

const golden = (json("agent/crates/memoar-daemon/tests/fixtures/masking-golden.json") as { cases: GoldenCase[] }).cases;
const corpus = json("server/test/fixtures/secret-scanner/corpus.json") as { budgetMs: number; cases: CorpusCase[] };

function config(masks: string[]): RedactionConfig {
  return { secrets: masks.includes("secrets"), emailAddresses: masks.includes("emailAddresses"), homePaths: masks.includes("homePaths") };
}

// Joined at run time, so no file spells a credential out.
function textOf(parts: CorpusCase["parts"]): string {
  return parts.map((part) => (typeof part === "string" ? part : part.repeat.repeat(part.times))).join("");
}

describe("masking parity with the capture agent", () => {
  it.each(golden.map((testCase) => [testCase.name, testCase] as const))("masks %s as the agent does", (_name, testCase) => {
    const out = redactText(testCase.text, config(testCase.masks));
    expect(out.text).toBe(testCase.masked);
    expect(out.replacements).toBe(testCase.count);
  });

  it.each(corpus.cases.map((testCase) => [testCase.name, testCase] as const))("masks the shared secret corpus: %s", (_name, testCase) => {
    const text = textOf(testCase.parts);
    const started = performance.now();
    const out = redactText(text, { secrets: true, emailAddresses: false, homePaths: false });
    expect(performance.now() - started).toBeLessThan(corpus.budgetMs);
    expect(out.text.replace(/\[REDACTED[^\]]*\]/gu, "[REDACTED]")).toBe(testCase.masked ?? text);
    expect(out.replacements).toBe(testCase.count);
    if (testCase.json) expect(() => JSON.parse(out.text) as unknown).not.toThrow();
  });
});

describe("email windows", () => {
  it("finds the same addresses as a scan of the whole text, around every separator", () => {
    const sample = ["test+one@example.test", "a@b.co.c@x.eu", "雪a@b.test", "@@ab@example.test", "e@local", "a.@b.co"];
    const whole = /\b[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gu;
    for (const separator of [" ", ",", "\n", "\"", "(", "]", ";"]) {
      const text = sample.join(separator);
      const windowed = maskRuns(text, new RegExp(whole.source, "gu"), "M", emailWindows(text))?.[0];
      expect(windowed).toBe(text.replace(whole, "M"));
    }
  });

  it("skips a large payload that holds no address", () => {
    const text = `"${"A".repeat(100_000)}" name@example.test`;
    expect(emailWindows(text).map(([, window]) => window)).toEqual(["name@example.test"]);
    expect(maskRuns("nothing here", /x@y/gu, "M", emailWindows("nothing here"))).toBeNull();
  });
});
