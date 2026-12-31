import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArchivedSession } from "../src/archive-store.js";
import { ENTITIES } from "../src/entities.js";
import { PostgresArchiveStore } from "../src/postgres-archive-store.js";
import { DeterministicEmbeddingProvider, DisabledSemanticSearchProvider, PostgresFtsBackend, PostgresVectorSearchProvider, SearchService } from "../src/search.js";
import { backfillPassages } from "../src/search/passages/backfill.js";
import { TEST_CONTEXT, TEST_SESSION } from "./fixtures/archive.js";
import { appRoleUrl, dockerAvailable, PostgresFixture, queryRows, seedAccount, startPostgres, stopPostgres } from "./helpers/postgres.js";

const usePostgres = process.env.MEMOAR_TEST_POSTGRES !== "0" && dockerAvailable();
const suite = usePostgres ? describe : describe.skip;
const FIXTURE = new PostgresFixture("memoar-passage-search-test");
const embeddings = new DeterministicEmbeddingProvider(768);

let owner: DataSource | null = null;
let app: DataSource | null = null;
let search: SearchService;
let store: PostgresArchiveStore;

const hex = (value: number, width = 12): string => value.toString(16).padStart(width, "0");

/** A session with the given texts, one turn each, alternating user and assistant. */
function sessionOf(index: number, title: string, texts: readonly string[], ext?: Record<string, unknown>): ArchivedSession {
  const base = structuredClone(TEST_SESSION);
  const prefix = `01b0${hex(index, 4)}`;
  return {
    ...base,
    id: `${prefix}-0000-7000-8000-000000000000`,
    title,
    summary: "",
    source: { ...base.source, nativeSessionId: `passage-${index}` },
    ...(ext ? { ext } : {}),
    turns: texts.map((text, ordinal) => ({
      id: `${prefix}-0001-7000-8000-${hex(ordinal)}`,
      ordinal,
      parentId: null,
      role: ordinal % 2 ? "assistant" : "user",
      createdAt: new Date(Date.parse("2026-12-01T10:00:00Z") + ordinal * 1000).toISOString(),
      blocks: [{ id: `${prefix}-0002-7000-8000-${hex(ordinal)}`, kind: "text", text }],
    })),
  };
}

const filler = (ordinal: number): string =>
  `Routine step ${ordinal}: ran the build again, read the log, adjusted a config value and checked the output carefully for regressions in the pipeline. `.repeat(3);
const DEEP_TURN = 3_200;
const long = sessionOf(1, "A very long agent session", Array.from({ length: 3_348 }, (_, ordinal) =>
  ordinal === DEEP_TURN ? "We agreed on the zebracorn handover: priorities are search quality first, then sync." : filler(ordinal)));
const sessions: ArchivedSession[] = [
  long,
  sessionOf(2, "Uploads", ["Große Sitzungen werden nur einmal pro Stunde hochgeladen, danach wird der Upload erneut gesendet.", "Verstanden."]),
  sessionOf(3, "数据库", ["数据库迁移失败了，需要回滚到上一个版本。", "好的。"]),
  sessionOf(4, "データベース", ["データベースの移行が失敗しました。", "了解です。"]),
  sessionOf(5, "قاعدة", ["فشل ترحيل قاعدة البيانات أمس.", "حسنا."]),
  sessionOf(6, "База", ["Миграция базы данных завершилась ошибкой.", "Понял."]),
  sessionOf(7, "Code", ["I fixed session_list_stats in server/src/search/backends.ts on prod-707d57f.", "Merged."]),
  sessionOf(8, "Codex approval review", ["Review: the guardian checked the quokka migration and approved it."], { codex: { subagent: "guardian" } }),
];

beforeAll(async () => {
  if (!usePostgres) return;
  owner = await startPostgres(FIXTURE);
  await seedAccount(owner, { userId: TEST_CONTEXT.userId, tenantId: TEST_CONTEXT.tenantId, email: "passages@example.test" });
  // Search runs as the least-privilege role, so every query meets the tenant policies.
  app = new DataSource({ type: "postgres", url: appRoleUrl(FIXTURE), entities: [...ENTITIES], synchronize: false });
  await app.initialize();
  store = new PostgresArchiveStore(app);
  for (const session of sessions) {
    await store.saveSession(TEST_CONTEXT, session);
    await store.embedPassages(TEST_CONTEXT, session.id, embeddings);
  }
  search = new SearchService(new PostgresFtsBackend(app, store), new PostgresVectorSearchProvider(app, store, embeddings));
}, 600_000);

afterAll(async () => {
  if (app?.isInitialized) await app.destroy();
  await stopPostgres(owner, FIXTURE);
});

async function lexical(query: string): Promise<{ id: string; highlight: string; turnStart?: number; turnEnd?: number }[]> {
  const result = await search.execute(TEST_CONTEXT, query, "lexical", {}, 10);
  return result.candidates.map((candidate) => ({
    id: candidate.session.id, highlight: candidate.highlight,
    ...(candidate.turnStart !== undefined ? { turnStart: candidate.turnStart, turnEnd: candidate.turnEnd! } : {}),
  }));
}

suite("passage search", () => {
  it("finds and quotes a term that appears only deep in a session longer than the search document", async () => {
    const [hit] = await lexical("zebracorn handover");
    expect(hit?.id).toBe(long.id);
    expect(hit?.highlight).toContain("zebracorn handover");
    expect(hit?.turnStart).toBeLessThanOrEqual(DEEP_TURN);
    expect(hit?.turnEnd).toBeGreaterThanOrEqual(DEEP_TURN);
  }, 60_000);

  it.each([
    ["German", "große Sitzungen Upload Stunde", 2, "Sitzungen"],
    ["Chinese", "迁移失败", 3, "迁移失败"],
    ["Japanese", "移行", 4, "移行"],
    ["Arabic", "ترحيل البيانات", 5, "ترحيل"],
    ["Russian, by stem", "миграция данные", 6, "Миграция"],
    ["code identifiers", "sessionListStats backends.ts", 7, "session_list_stats"],
  ])("matches %s text", async (_language, query, index, quoted) => {
    const [hit] = await lexical(query);
    expect(hit?.id).toBe(sessions[index - 1]!.id);
    expect(hit?.highlight).toContain(quoted);
  }, 60_000);

  it("falls back to any term when no passage has them all", async () => {
    const hits = await lexical("zebracorn nichtvorhandenwort");
    expect(hits[0]?.id).toBe(long.id);
  }, 60_000);

  it("finds a misspelled word through the archive's vocabulary", async () => {
    const hits = await lexical("zebracron");
    expect(hits[0]?.id).toBe(long.id);
    expect(hits[0]?.highlight).toContain("zebracorn");
  }, 60_000);

  it("searches a guardian review like any other session", async () => {
    expect((await lexical("quokka"))[0]?.id).toBe(sessions[7]!.id);
  }, 60_000);

  it("ranks sessions by their nearest passage and quotes it", async () => {
    const result = await search.execute(TEST_CONTEXT, "Große Sitzungen werden nur einmal pro Stunde hochgeladen", "semantic", {}, 5);
    expect(result.realizedMode).toBe("semantic");
    expect(result.candidates[0]?.session.id).toBe(sessions[1]!.id);
    expect(result.candidates[0]?.highlight).toContain("Stunde");
  }, 60_000);

  it("rebuilds and embeds the passages of sessions saved before the index, once", async () => {
    await owner!.query(`DELETE FROM session_passages WHERE "sessionId" = $1`, [sessions[2]!.id]);
    const backfillStore = Object.assign(store, { listTenantIds: () => Promise.resolve([TEST_CONTEXT.tenantId]) });
    const first = await backfillPassages(backfillStore, embeddings);
    expect(first).toMatchObject({ sessions: 1, failed: 0 });
    const [row] = await queryRows<{ passages: number; embedded: number }>(owner!, `
      SELECT count(*)::int AS passages, count(embedding)::int AS embedded FROM session_passages WHERE "sessionId" = $1`, [sessions[2]!.id]);
    expect(row).toEqual({ passages: 2, embedded: 2 });
    expect(await backfillPassages(backfillStore, embeddings)).toEqual({ sessions: 0, passagesEmbedded: 0, failed: 0 });
  }, 120_000);

  it("keeps unchanged passages and their vectors when a growing session is saved again", async () => {
    const before = await queryRows<{ id: string }>(owner!, `SELECT id FROM session_passages WHERE "sessionId" = $1 ORDER BY ordinal`, [sessions[1]!.id]);
    const grown = { ...sessions[1]!, turns: [...sessions[1]!.turns, { ...structuredClone(sessions[1]!.turns[1]!), id: "01b00002-0001-7000-8000-0000000000ff", ordinal: 2 }] };
    grown.turns[2]!.blocks = [{ id: "01b00002-0002-7000-8000-0000000000ff", kind: "text", text: "Ein weiterer Satz." }];
    await store.saveSession(TEST_CONTEXT, grown);
    const after = await queryRows<{ id: string; embedded: boolean }>(owner!, `
      SELECT id, embedding IS NOT NULL AS embedded FROM session_passages WHERE "sessionId" = $1 ORDER BY ordinal`, [sessions[1]!.id]);
    expect(after[0]).toEqual({ id: before[0]!.id, embedded: true });
    expect(await store.embedPassages(TEST_CONTEXT, sessions[1]!.id, embeddings)).toBe(1);
  }, 60_000);

  it("leaves lexical search working with semantic search disabled", async () => {
    const plain = new SearchService(new PostgresFtsBackend(app!, store), new DisabledSemanticSearchProvider());
    const result = await plain.execute(TEST_CONTEXT, "zebracorn", "hybrid", {}, 5);
    expect(result.candidates[0]?.session.id).toBe(long.id);
  }, 60_000);
});
