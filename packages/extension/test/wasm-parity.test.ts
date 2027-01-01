/**
 * The WebAssembly build of the shared engine gives what the native build
 * gives, on the fixtures the native tests hold it to:
 *
 * - masking: `agent/crates/memoar-account-sync/tests/fixtures/masking-golden.json`
 *   and the archive's secret corpus, `server/test/fixtures/secret-scanner/corpus.json`
 * - passes: `agent/crates/memoar-account-sync/tests/fixtures/pass-scenarios.json`,
 *   driven here through the extension's own pass runner.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isTextMedia, type Masks, redact, scheduled, services } from "../src/core.js";
import { runPass } from "../src/sync/pass-runner.js";
import type { FetchRequest } from "../src/transport/tab-transport.js";

const repo = join(import.meta.dirname, "../../..");
const json = <T>(path: string): T => JSON.parse(readFileSync(join(repo, path), "utf8")) as T;
const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
const encode = (value: string): Uint8Array => new TextEncoder().encode(value);

interface GoldenCase { name: string; masks: string[]; text: string; masked: string; count: number }
interface CorpusCase { name: string; parts: (string | { repeat: string; times: number })[]; masked?: string; json?: boolean }
interface Route { url: string; status?: number; body: string; retryAfter?: number; contentType?: string }
interface Scenario {
  name: string; service: string; now: string; seed: number; state: object; routes: Route[];
  expect: { requests: number; waits: number; stored: string[]; files: [string, string][]; outcome: object; health: object; known: object; fetchedToday: number; listingComplete: boolean };
}

const golden = json<{ cases: GoldenCase[] }>("agent/crates/memoar-account-sync/tests/fixtures/masking-golden.json").cases;
const corpus = json<{ cases: CorpusCase[] }>("server/test/fixtures/secret-scanner/corpus.json").cases;
const scenarios = json<{ scenarios: Scenario[] }>("agent/crates/memoar-account-sync/tests/fixtures/pass-scenarios.json").scenarios;

const masksOf = (names: string[]): Masks => ({ secrets: names.includes("secrets"), emailAddresses: names.includes("emailAddresses"), homePaths: names.includes("homePaths") });

describe("masking in the WebAssembly build", () => {
  it.each(golden.map((testCase) => [testCase.name, testCase] as const))("masks %s as the native build does", (_name, testCase) => {
    expect(text(redact(encode(testCase.text), masksOf(testCase.masks)))).toBe(testCase.masked);
  });

  it.each(corpus.map((testCase) => [testCase.name, testCase] as const))("masks the shared secret corpus: %s", (_name, testCase) => {
    const input = testCase.parts.map((part) => (typeof part === "string" ? part : part.repeat.repeat(part.times))).join("");
    const out = text(redact(encode(input), masksOf(["secrets"])));
    expect(out.replace(/\[REDACTED[^\]]*\]/gu, "[REDACTED]")).toBe(testCase.masked ?? input);
  });

  it("refuses bytes it cannot mask safely, and tells text media from binary", () => {
    expect(() => redact(new Uint8Array([0xff, ...encode(" eve@example.test")]), masksOf(["emailAddresses"]))).toThrow(/secret/u);
    expect(isTextMedia("application/json")).toBe(true);
    expect(isTextMedia("image/png")).toBe(false);
    expect(isTextMedia(null)).toBe(false);
  });
});

describe("passes in the WebAssembly build", () => {
  it.each(scenarios.map((scenario) => [scenario.name, scenario] as const))("%s", async (_name, scenario) => {
    const sent: FetchRequest[] = [];
    const waits: number[] = [];
    const stored: string[] = [];
    const files: [string, string | null, Uint8Array][] = [];
    const now = Date.parse(scenario.now);
    const result = await runPass(scenario.service, JSON.stringify(scenario.state), {
      transport: {
        send: (request) => {
          sent.push(request);
          const route = scenario.routes.find((candidate) => candidate.url === request.url);
          return Promise.resolve(route
            ? { status: route.status ?? 200, body: route.body, retryAfter: route.retryAfter ?? null, contentType: route.contentType ?? null }
            : { status: 404, body: "", retryAfter: null, contentType: null });
        },
      },
      sink: {
        store: (summary) => { stored.push(summary.id); return Promise.resolve(); },
        storeFile: (file, bytes, contentType) => { files.push([file.id, contentType, bytes]); return Promise.resolve(); },
      },
      saveState: () => Promise.resolve(),
      now: () => now,
      sleep: (ms) => { waits.push(ms); return Promise.resolve(); },
      alive: () => true,
    }, scenario.seed);
    const expected = scenario.expect;
    expect(sent).toHaveLength(expected.requests);
    expect(waits).toHaveLength(expected.waits);
    expect(waits.every((ms) => ms >= 1000 && ms <= 3000)).toBe(true);
    expect(stored).toEqual(expected.stored);
    expect(files.map(([id, media]) => [id, media])).toEqual(expected.files);
    for (const [, , bytes] of files) expect(btoa(String.fromCharCode(...bytes))).toBe("iVBORw0KGgo=");
    expect(result?.outcome).toEqual(expected.outcome);
    const state = JSON.parse(result?.state ?? "{}") as Record<string, unknown>;
    for (const field of ["health", "known", "fetchedToday", "listingComplete"] as const) expect(state[field]).toEqual(expected[field]);
    expect(sent.filter((request) => request.url.includes("/backend-api/")).every((request) => request.headers === "chatgpt-bearer")).toBe(true);
  });

  it("offers the verified services and answers when a pass is due", () => {
    expect(services().map((service) => [service.id, service.source, service.verified])).toEqual([["chatgpt", "chatgpt-web", true], ["claude", "claude-web", true]]);
    expect(scheduled(JSON.stringify({ connected: true }), Date.parse("2027-01-01T00:00:00Z"))).toBe(true);
    expect(scheduled(JSON.stringify({ connected: false }), 0)).toBe(false);
    expect(() => scheduled("not json", 0)).toThrow();
  });
});
