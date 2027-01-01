import { describe, expect, it } from "vitest";
import type { ArchivedSession, RedactionStatus, TenantContext } from "../src/archive-store.js";
import { DevArchiveStore } from "../src/dev-archive-store.js";
import { likePattern } from "../src/store/postgres/runner.js";
import { TEST_CONTEXT, TEST_SESSION } from "./fixtures/archive.js";
import {
  DeterministicLexicalBackend,
  PackService,
  SearchService,
  type SearchBackend,
  type SearchCandidate,
  type SemanticSearchProvider,
} from "../src/search.js";

it("treats masked paths, percentages and Windows separators as literal search text", () => {
  expect(likePattern("/home/[REDACTED_USER]/100%")).toBe("%/home/[REDACTED\\_USER]/100\\%%");
  expect(likePattern("C:\\src\\test")).toBe("%C:\\\\src\\\\test%");
});

const CLOCK = (): Date => new Date("2026-08-18T00:00:00.000Z");

const PACK_REQUEST = {
  query: "archive parser decision",
  maxTokens: 64,
  maxEvidence: 1,
  maxSessions: 1,
  maxExcerptChars: 80,
  freshnessPolicy: "mixed" as const,
  staleAfterDays: 30,
};

function sessionWith(id: string, redactionStatus: RedactionStatus): ArchivedSession {
  return { ...structuredClone(TEST_SESSION), id, redactionStatus };
}

async function packOver(sessions: readonly ArchivedSession[], overrides: Partial<typeof PACK_REQUEST> = {}): Promise<Record<string, unknown>> {
  const store = new DevArchiveStore();
  for (const session of sessions) await store.saveSession(TEST_CONTEXT, session);
  const search = new SearchService(new DeterministicLexicalBackend(store), {
    search: () => Promise.reject(new Error("semantic_provider_unavailable")),
  });
  return new PackService(search, CLOCK).build(TEST_CONTEXT, { ...PACK_REQUEST, ...overrides });
}

/**
 * A pack is evidence an agent is expected to cite. The turn range printed next
 * to an excerpt is the citation, so it has to name the turns the excerpt
 * actually carries — not the turns it would have carried had the budget been
 * bigger.
 */
describe("pack citations", () => {
  it("names only the turns the truncated excerpt actually carries", async () => {
    const pack = await packOver([TEST_SESSION]);
    const evidence = pack.evidence as { turnStart: number; turnEnd: number; excerpt: string }[];
    const cited = evidence[0]!;

    // The fixture's first turn alone overruns an 80-character excerpt, so the
    // second turn — the one that holds the actual decision — is not in the pack.
    expect(cited.excerpt).not.toContain("[turn 1]");
    expect(cited.turnEnd, "cited a turn the excerpt does not contain").toBe(0);
    expect(pack.markdown).toContain(`turns ${cited.turnStart}-${cited.turnEnd}`);
    expect(pack.markdown as string).not.toContain("turns 0-1");
  });

  it("still names the whole range when the whole range fits", async () => {
    const pack = await packOver([TEST_SESSION], { maxTokens: 4_000, maxExcerptChars: 20_000 });
    const evidence = pack.evidence as { turnStart: number; turnEnd: number; excerpt: string }[];
    expect(evidence[0]!.excerpt).toContain("[turn 1]");
    expect(evidence[0]!.turnEnd).toBe(1);
  });
});

/**
 * Sessions carry `clear | findings | reviewed`; a pack reports
 * `clear | findings | mixed`. Two vocabularies, and the mapping between them is
 * the whole finding: "reviewed" means secrets were found and then reviewed, so
 * a pack built from reviewed evidence is not a pack with nothing in it.
 */
describe("pack redaction status", () => {
  it("does not report evidence from a reviewed session as clear", async () => {
    const pack = await packOver([sessionWith(TEST_SESSION.id, "reviewed")]);
    expect((pack.evidence as unknown[]).length).toBe(1);
    expect(pack.redactionStatus, "a reviewed session carries findings").toBe("findings");
  });

  it("reports mixed when clear and reviewed evidence sit in the same pack", async () => {
    const pack = await packOver(
      [sessionWith(TEST_SESSION.id, "clear"), sessionWith("0191cafe-0000-7000-8000-00000000e001", "reviewed")],
      { maxEvidence: 2, maxSessions: 2, maxTokens: 400 },
    );
    expect((pack.evidence as unknown[]).length).toBe(2);
    expect(pack.redactionStatus).toBe("mixed");
  });

  it("still reports clear when every session is clear", async () => {
    const pack = await packOver([sessionWith(TEST_SESSION.id, "clear")]);
    expect(pack.redactionStatus).toBe("clear");
  });
});

class CountingBackend implements SearchBackend {
  calls = 0;

  constructor(private readonly outcome: () => Promise<SearchCandidate[]> = () => Promise.resolve([])) {}

  lexical(): Promise<SearchCandidate[]> {
    this.calls += 1;
    return this.outcome();
  }

  sessions(): Promise<never[]> {
    return Promise.resolve([]);
  }
}

function semanticProvider(outcome: () => Promise<SearchCandidate[]>): SemanticSearchProvider {
  return { search: outcome };
}

const CONTEXT: TenantContext = TEST_CONTEXT;

describe("search legs", () => {
  it("does not run the lexical query for a semantic-only search", async () => {
    const backend = new CountingBackend();
    const service = new SearchService(backend, semanticProvider(() => Promise.resolve([])));

    const result = await service.execute(CONTEXT, "archive", "semantic", {}, 10);

    expect(result.realizedMode).toBe("semantic");
    expect(backend.calls, "a semantic search paid for a lexical query it never read").toBe(0);
  });

  it("still falls back to lexical when the semantic provider is unavailable", async () => {
    const backend = new CountingBackend();
    const service = new SearchService(backend, semanticProvider(() => Promise.reject(new Error("semantic_provider_unavailable"))));

    const result = await service.execute(CONTEXT, "archive", "semantic", {}, 10);

    expect(result.realizedMode).toBe("lexical");
    expect(result.semanticFailure).toBe("semantic_provider_unavailable");
    expect(backend.calls).toBe(1);
  });

  /**
   * The lexical promise used to be created first and read last, so between a
   * lexical rejection and the semantic leg settling it had no handler attached.
   * Node's default for an unhandled rejection is to terminate the process: a
   * database blip during one search took the server down rather than returning
   * a 500 for that request.
   */
  it("observes a lexical failure that lands while the semantic leg is in flight", async () => {
    const unhandled: unknown[] = [];
    const record = (reason: unknown): void => { unhandled.push(reason); };
    process.on("unhandledRejection", record);
    try {
      const backend = new CountingBackend(() => Promise.reject(new Error("lexical_backend_down")));
      const service = new SearchService(backend, semanticProvider(async () => {
        await new Promise((resolve) => { setTimeout(resolve, 10); });
        return [];
      }));

      await expect(service.execute(CONTEXT, "archive", "hybrid", {}, 10)).rejects.toThrow("lexical_backend_down");
      await new Promise((resolve) => { setTimeout(resolve, 10); });
      expect(unhandled, "the lexical rejection went unobserved and would have killed the process").toEqual([]);
    } finally {
      process.off("unhandledRejection", record);
    }
  });
});

it("begins a short pack at the later matching turn and skips tool output", async () => {
  const session = structuredClone(TEST_SESSION);
  session.turns[0]!.blocks[0]!.kind = "tool_result";
  session.turns[0]!.blocks[0]!.text = "pelicanferry hidden output";
  session.turns[1]!.blocks[0]!.text = "unrelated ".repeat(1000) + "pelicanferry departure";
  const pack = await packOver([session], { query: "pelicanferry" });
  expect(pack.evidence).toMatchObject([{ turnStart: 1, turnEnd: 1 }]);
  expect(pack.markdown).toContain("pelicanferry departure");
  expect(pack.markdown).not.toContain("hidden output");
});

it("ranks a session both legs found first, keeps the lexical order of the rest and adds related hits after them", async () => {
  const candidates = Array.from({ length: 7 }, (_, i) => ({
    session: sessionWith(String(i), "clear"), score: 10 - i, highlight: "archive parser",
  }));
  const search = new SearchService({
    lexical: () => Promise.resolve(candidates.slice(0, 6)),
    sessions: () => Promise.resolve([]),
  }, { search: () => Promise.resolve([candidates[5]!, candidates[6]!]) });
  const result = await search.execute(TEST_CONTEXT, "archive parser", "hybrid");
  expect(result.candidates.map((item) => item.session.id)).toEqual(["5", "0", "1", "2", "3", "4", "6"]);
});

describe("codex approval reviews", () => {
  it("searches the guardian reviewer like every other session", async () => {
    const store = new DevArchiveStore();
    const work = sessionWith("00000000-0000-4000-8000-0000000000a1", "clear");
    const review = { ...sessionWith("00000000-0000-4000-8000-0000000000a2", "clear"), ext: { codex: { subagent: "guardian", parentNativeSessionId: "parent" } } };
    const spawned = { ...sessionWith("00000000-0000-4000-8000-0000000000a3", "clear"), ext: { codex: { subagent: "thread_spawn", parentNativeSessionId: "parent" } } };
    for (const session of [work, review, spawned]) await store.saveSession(TEST_CONTEXT, session);
    const backend = new DeterministicLexicalBackend(store);

    const found = await backend.lexical(TEST_CONTEXT, "archive parser decision", {}, 10);

    expect(found.map((candidate) => candidate.session.id).sort()).toEqual([work.id, review.id, spawned.id]);
  });
});
