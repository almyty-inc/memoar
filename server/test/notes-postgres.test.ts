import type { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PostgresArchiveStore } from "../src/postgres-archive-store.js";
import { SessionsService } from "../src/sessions.js";
import { TEST_CONTEXT, TEST_SESSION } from "./fixtures/archive.js";
import { dockerAvailable, PostgresFixture, queryRows, seedAccount, startPostgres, stopPostgres } from "./helpers/postgres.js";

const usePostgres = process.env.MEMOAR_TEST_POSTGRES !== "0" && dockerAvailable();
const suite = usePostgres ? describe : describe.skip;
const FIXTURE = new PostgresFixture("memoar-notes-test");
const OTHER_ID = "01a01800-0000-7000-8000-000000000002";

let dataSource: DataSource | null = null;
let store: PostgresArchiveStore;

beforeAll(async () => {
  if (!usePostgres) return;
  dataSource = await startPostgres(FIXTURE);
  await seedAccount(dataSource, { userId: TEST_CONTEXT.userId, tenantId: TEST_CONTEXT.tenantId, email: "notes@example.test" });
  store = new PostgresArchiveStore(dataSource);
  await store.saveSession(TEST_CONTEXT, TEST_SESSION);
  const other = structuredClone(TEST_SESSION);
  other.id = OTHER_ID;
  other.source = { ...other.source, nativeSessionId: "notes-other" };
  other.turns = other.turns.map((turn, turnIndex) => ({
    ...turn,
    id: `01a01801-${String(turnIndex).padStart(4, "0")}-7000-8000-000000000002`,
    parentId: turnIndex === 0 ? null : `01a01801-${String(turnIndex - 1).padStart(4, "0")}-7000-8000-000000000002`,
    blocks: turn.blocks.map((block, blockIndex) => ({ ...block, id: `01a01802-00${String(blockIndex).padStart(2, "0")}-7000-8000-00000000${String(turnIndex).padStart(4, "0")}` })),
  }));
  await store.saveSession(TEST_CONTEXT, other);
}, 180_000);

afterAll(async () => { await stopPostgres(dataSource, FIXTURE); });

suite("notes in Postgres", () => {
  it("stores the author and reads an old row without one as unknown", async () => {
    const authored = await store.createAnnotation(TEST_CONTEXT, {
      sessionId: TEST_SESSION.id, kind: "note", value: { markdown: "the pelicanferry plan" },
      author: { kind: "agent", id: "grant-1", name: "Claude" },
    });
    expect(authored.author).toEqual({ kind: "agent", id: "grant-1", name: "Claude" });
    const legacy = await store.createAnnotation(TEST_CONTEXT, { sessionId: TEST_SESSION.id, kind: "summary", value: { text: "older summary" } });
    expect(legacy.author).toBeUndefined();
    const listed = await store.listAnnotations(TEST_CONTEXT, TEST_SESSION.id);
    expect(listed.find((annotation) => annotation.id === authored.id)?.author?.name).toBe("Claude");
  });

  it("counts notes and summaries per session in one grouped query, not pins or tags", async () => {
    await store.createAnnotation(TEST_CONTEXT, { sessionId: TEST_SESSION.id, kind: "pin", value: {} });
    const counts = await store.noteCounts(TEST_CONTEXT, [TEST_SESSION.id, OTHER_ID]);
    expect(counts.get(TEST_SESSION.id)).toBe(2);
    expect(counts.has(OTHER_ID)).toBe(false);
    const index = await queryRows<{ indexname: string }>(dataSource!, `SELECT indexname FROM pg_indexes WHERE tablename = 'annotations'`);
    expect(index.map((row) => row.indexname)).toContain("IDX_annotations_notes_by_session");
  });

  it("puts the count on the session list", async () => {
    const page = await new SessionsService(store).list(TEST_CONTEXT, {});
    const rows = page.items as { id: string; noteCount: number }[];
    expect(rows.find((row) => row.id === TEST_SESSION.id)?.noteCount).toBe(2);
    expect(rows.find((row) => row.id === OTHER_ID)?.noteCount).toBe(0);
  });

  it("finds notes by word and by literal substring", async () => {
    const byWord = await store.searchNotes(TEST_CONTEXT, "pelicanferry", 10);
    expect(byWord.map((match) => match.kind)).toEqual(["note"]);
    expect(byWord[0]!.sessionId).toBe(TEST_SESSION.id);
    const bySummary = await store.searchNotes(TEST_CONTEXT, "older summary", 10);
    expect(bySummary.map((match) => match.kind)).toEqual(["summary"]);
    expect(await store.searchNotes(TEST_CONTEXT, "100%", 10)).toEqual([]);
  });
});
