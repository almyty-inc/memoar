import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArchivedSession } from "../src/archive-store.js";
import { ENTITIES } from "../src/entities.js";
import { PostgresArchiveStore } from "../src/postgres-archive-store.js";
import { DisabledSemanticSearchProvider, PostgresFtsBackend, SearchService } from "../src/search.js";
import { forgetFullTextIndexUsable, fullTextIndexUsable } from "../src/search/passage-rounds.js";
import { termStatisticsStale } from "../src/search/passages/term-stats.js";
import { refreshStaleTermStatistics } from "../src/search/passages/term-stats-refresh.js";
import { TEST_CONTEXT, TEST_SESSION } from "./fixtures/archive.js";
import { distractors, NL_QUESTIONS, NL_SESSIONS, turnsOf } from "./fixtures/nl-questions.js";
import { appRoleUrl, dockerAvailable, PostgresFixture, queryRows, seedAccount, startPostgres, stopPostgres } from "./helpers/postgres.js";

const usePostgres = process.env.MEMOAR_TEST_POSTGRES !== "0" && dockerAvailable();
const suite = usePostgres ? describe : describe.skip;
const FIXTURE = new PostgresFixture("memoar-nl-search-test");
const OTHER_TENANT = "0191cafe-0000-7000-8000-0000000000aa";

let owner: DataSource | null = null;
let app: DataSource | null = null;
let search: SearchService;
const ids = new Map<string, string>();

const hex = (value: number, width = 12): string => value.toString(16).padStart(width, "0");

function sessionOf(index: number, title: string, texts: readonly string[]): ArchivedSession {
  const base = structuredClone(TEST_SESSION);
  const prefix = `01c0${hex(index, 4)}`;
  return {
    ...base, id: `${prefix}-0000-7000-8000-000000000000`, title, summary: "",
    source: { ...base.source, nativeSessionId: `nl-${index}` },
    turns: texts.map((text, ordinal) => ({
      id: `${prefix}-0001-7000-8000-${hex(ordinal)}`, ordinal, parentId: null, role: ordinal % 2 ? "assistant" : "user",
      createdAt: new Date(Date.parse("2026-12-01T10:00:00Z") + ordinal * 1000).toISOString(),
      blocks: [{ id: `${prefix}-0002-7000-8000-${hex(ordinal)}`, kind: "text", text }],
    })),
  };
}

beforeAll(async () => {
  if (!usePostgres) return;
  owner = await startPostgres(FIXTURE);
  await seedAccount(owner, { userId: TEST_CONTEXT.userId, tenantId: TEST_CONTEXT.tenantId, email: "nl@example.test" });
  app = new DataSource({ type: "postgres", url: appRoleUrl(FIXTURE), entities: [...ENTITIES], synchronize: false });
  await app.initialize();
  const store = new PostgresArchiveStore(app);
  for (const [index, session] of NL_SESSIONS.entries()) {
    const saved = sessionOf(index + 1, session.title, turnsOf(session, index));
    ids.set(session.key, saved.id);
    await store.saveSession(TEST_CONTEXT, saved);
  }
  for (const [index, filler] of distractors(60).entries()) await store.saveSession(TEST_CONTEXT, sessionOf(100 + index, filler.title, filler.turns));
  search = new SearchService(new PostgresFtsBackend(app, store), new DisabledSemanticSearchProvider());
}, 600_000);

afterAll(async () => {
  if (app?.isInitialized) await app.destroy();
  await stopPostgres(owner, FIXTURE);
});

async function expectAnswered(question: (typeof NL_QUESTIONS)[number]): Promise<void> {
  const result = await search.execute(TEST_CONTEXT, question.question, "lexical", {}, 5);
  const [top] = result.candidates;
  expect(top?.session.id, question.question).toBe(ids.get(question.session));
  expect(top?.highlight, question.question).toContain(question.quoted);
}

suite("natural-language questions in any language", () => {
  it.each(NL_QUESTIONS.map((question) => [question.language, question] as const))(
    "answers a %s question by its rare words before any statistics are built", async (_language, question) => {
      await expectAnswered(question);
    }, 60_000);

  it("builds the term statistics for an archive once, under its tenant, and keeps them to it", async () => {
    const tenants = [TEST_CONTEXT.tenantId, OTHER_TENANT];
    expect(await refreshStaleTermStatistics(app!, tenants)).toBe(1);
    const [stats] = await queryRows<{ passages: number; terms: number }>(owner!, `
      SELECT (SELECT passages FROM passage_stats WHERE "tenantId" = $1) AS passages,
             (SELECT count(*)::int FROM passage_term_stats WHERE "tenantId" = $1) AS terms`, [TEST_CONTEXT.tenantId]);
    expect(stats!.passages).toBeGreaterThan(70);
    expect(stats!.terms).toBeGreaterThan(50);
    // Fresh statistics are not rebuilt again.
    expect(await refreshStaleTermStatistics(app!, tenants)).toBe(0);
    const stale = await app!.transaction(async (manager) => {
      await manager.query("SELECT set_config('memoar.tenant_id', $1, true)", [TEST_CONTEXT.tenantId]);
      return termStatisticsStale(manager, TEST_CONTEXT.tenantId);
    });
    expect(stale).toBe(false);
    // Another tenant reads none of them through the app role.
    const visible = await app!.transaction(async (manager) => {
      await manager.query("SELECT set_config('memoar.tenant_id', $1, true)", [OTHER_TENANT]);
      return manager.query<{ n: number }[]>("SELECT count(*)::int AS n FROM passage_term_stats");
    });
    expect(visible[0]!.n).toBe(0);
  }, 120_000);

  it.each(NL_QUESTIONS.map((question) => [question.language, question] as const))(
    "answers a %s question from the built statistics", async (_language, question) => {
      await expectAnswered(question);
    }, 60_000);

  it("still finds a short keyword query by all of its words", async () => {
    const result = await search.execute(TEST_CONTEXT, "ts_match_vq leakproof", "lexical", {}, 5);
    expect(result.candidates[0]?.session.id).toBe(ids.get("rls"));
    expect(result.candidates[0]?.precise).toBe(true);
  }, 60_000);

  it("ranks the same whether the full-text index serves the app role or every passage is read once", async () => {
    const queries = [...NL_QUESTIONS.map((question) => question.question), "ts_match_vq leakproof"];
    const ranking = async (): Promise<string[]> => {
      const lists: string[] = [];
      for (const query of queries) {
        const result = await search.execute(TEST_CONTEXT, query, "lexical", {}, 5);
        lists.push(result.candidates.map((candidate) => `${candidate.session.id}${candidate.precise ? "!" : ""}`).join(" "));
      }
      return lists;
    };
    const usable = () => app!.transaction((manager) => fullTextIndexUsable(manager));
    expect(await usable(), "the test migration role is not a superuser, so the index stays unusable").toBe(false);
    const scanned = await ranking();
    await owner!.query("ALTER FUNCTION ts_match_vq(tsvector, tsquery) LEAKPROOF COST 1000");
    forgetFullTextIndexUsable();
    try {
      expect(await usable()).toBe(true);
      expect(await ranking()).toEqual(scanned);
    } finally {
      await owner!.query("ALTER FUNCTION ts_match_vq(tsvector, tsquery) NOT LEAKPROOF COST 1");
      forgetFullTextIndexUsable();
    }
  }, 120_000);
});
