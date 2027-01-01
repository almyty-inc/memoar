import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isResolvable } from "../src/annotations/source-span.js";
import { NoteSourceSpans1700000037000 } from "../src/migrations/1700000037000-NoteSourceSpans.js";
import { PostgresArchiveStore } from "../src/postgres-archive-store.js";
import { TEST_CONTEXT, TEST_SESSION } from "./fixtures/archive.js";
import { dockerAvailable, migrationRoleUrl, PostgresFixture, queryRows, seedAccount, startPostgres, stopPostgres } from "./helpers/postgres.js";

/**
 * Notes and summaries stored before the stores stamped a span get one from the
 * migration, resolved the way the stores resolve it. Rows are written the way
 * the old writers wrote them: straight into the table, with no span.
 */
const usePostgres = process.env.MEMOAR_TEST_POSTGRES !== "0" && dockerAvailable();
const suite = usePostgres ? describe : describe.skip;
const FIXTURE = new PostgresFixture("memoar-note-spans-migration-test");

let owner: DataSource | null = null;

beforeAll(async () => {
  if (!usePostgres) return;
  owner = await startPostgres(FIXTURE);
  await seedAccount(owner, { userId: TEST_CONTEXT.userId, tenantId: TEST_CONTEXT.tenantId, email: "spans@example.test" });
}, 300_000);

afterAll(async () => { await stopPostgres(owner, FIXTURE); });

const [FIRST, SECOND] = TEST_SESSION.turns;
const rows: { id: string; turnId: string | null; blockId: string | null; kind: string; value: Record<string, unknown> }[] = [
  { id: "0191cafe-0000-7000-8000-0000000e0001", turnId: null, blockId: null, kind: "summary", value: { summary: "Whole session." } },
  { id: "0191cafe-0000-7000-8000-0000000e0002", turnId: SECOND!.id, blockId: null, kind: "note", value: { text: "On turn one." } },
  { id: "0191cafe-0000-7000-8000-0000000e0003", turnId: null, blockId: FIRST!.blocks[0]!.id, kind: "note", value: { markdown: "On a block." } },
  { id: "0191cafe-0000-7000-8000-0000000e0004", turnId: null, blockId: null, kind: "note", value: { markdown: "Cited too far.", source: { turnStart: 0, turnEnd: 9 } } },
  { id: "0191cafe-0000-7000-8000-0000000e0005", turnId: null, blockId: null, kind: "tag", value: { tag: "left alone" } },
];

suite("stamping source spans on stored notes", () => {
  it("resolves each note the way the stores do, and leaves other kinds alone", async () => {
    const store = new PostgresArchiveStore(owner!);
    await store.saveSession(TEST_CONTEXT, TEST_SESSION);
    for (const row of rows) {
      await owner!.query(
        `INSERT INTO annotations (id, "tenantId", "sessionId", "turnId", "blockId", kind, value) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [row.id, TEST_CONTEXT.tenantId, TEST_SESSION.id, row.turnId, row.blockId, row.kind, JSON.stringify(row.value)],
      );
    }

    await runAs(migrationRoleUrl(FIXTURE));
    await runAs(migrationRoleUrl(FIXTURE));

    const stored = await queryRows<{ id: string; value: Record<string, unknown> }>(owner!, `SELECT id, value FROM annotations ORDER BY id`);
    const spans = Object.fromEntries(stored.map((row) => [row.id, row.value.span ?? null]));
    const session = TEST_SESSION.id;
    expect(spans).toEqual({
      [rows[0]!.id]: { sessionId: session, turnStart: 0, turnEnd: 1 },
      [rows[1]!.id]: { sessionId: session, turnStart: 1, turnEnd: 1 },
      [rows[2]!.id]: { sessionId: session, turnStart: 0, turnEnd: 0, blockId: FIRST!.blocks[0]!.id },
      [rows[3]!.id]: { sessionId: session, turnStart: 0, turnEnd: 1 },
      [rows[4]!.id]: null,
    });
    for (const row of stored.slice(0, 4)) expect(isResolvable({ sessionId: session, value: row.value }, TEST_SESSION)).toBe(true);
  });
});

async function runAs(url: string): Promise<void> {
  const connection = new DataSource({ type: "postgres", url, entities: [], synchronize: false });
  await connection.initialize();
  const queryRunner = connection.createQueryRunner();
  try {
    await queryRunner.startTransaction();
    try {
      await new NoteSourceSpans1700000037000().up(queryRunner);
      await queryRunner.commitTransaction();
    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    }
  } finally {
    await queryRunner.release();
    await connection.destroy();
  }
}
