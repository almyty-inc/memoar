import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArchivedSession } from "../src/archive-store.js";
import { SessionActivityDates1700000025000 } from "../src/migrations/1700000025000-SessionActivityDates.js";
import { PostgresArchiveStore } from "../src/postgres-archive-store.js";
import { TEST_CONTEXT, TEST_SESSION } from "./fixtures/archive.js";
import { dockerAvailable, migrationRoleUrl, PostgresFixture, queryRows, seedAccount, startPostgres, stopPostgres } from "./helpers/postgres.js";

/**
 * Sessions archived with the capture time as their dates get their turns'
 * dates instead. Rows are written the way the old ingest wrote them.
 */
const usePostgres = process.env.MEMOAR_TEST_POSTGRES !== "0" && dockerAvailable();
const suite = usePostgres ? describe : describe.skip;
const FIXTURE = new PostgresFixture("memoar-activity-dates-migration-test");
const CAPTURED = "2026-12-07T11:36:00.000Z";

let owner: DataSource | null = null;

beforeAll(async () => {
  if (!usePostgres) return;
  owner = await startPostgres(FIXTURE);
  await seedAccount(owner, { userId: TEST_CONTEXT.userId, tenantId: TEST_CONTEXT.tenantId, email: "dates@example.test" });
}, 300_000);

afterAll(async () => { await stopPostgres(owner, FIXTURE); });

function session(id: string): ArchivedSession {
  const value = structuredClone(TEST_SESSION);
  value.id = id;
  value.source = { ...value.source, nativeSessionId: `native-${id}` };
  value.createdAt = CAPTURED;
  value.updatedAt = CAPTURED;
  value.turns = value.turns.map((turn, index) => ({
    ...turn,
    id: `${id.slice(0, 24)}${(0xa00 + index).toString(16).padStart(12, "0")}`,
    parentId: null,
    blocks: turn.blocks.map((block, blockIndex) => ({ ...block, id: `${id.slice(0, 24)}${(0xb00 + index * 8 + blockIndex).toString(16).padStart(12, "0")}` })),
  }));
  return value;
}

suite("dating archived sessions by their turns", () => {
  it("moves both dates to the first and last turn, ignoring undated Claude Code summaries", async () => {
    const store = new PostgresArchiveStore(owner!);
    const plain = session("0191cafe-0000-7000-8000-0000000d1000");
    const summarised = session("0191cafe-0000-7000-8000-0000000d2000");
    // A summary line had no timestamp and was dated with the capture.
    summarised.turns.push({
      id: "0191cafe-0000-7000-8000-0000000d2fff", ordinal: summarised.turns.length, parentId: null, role: "system", createdAt: CAPTURED,
      blocks: [{ id: "0191cafe-0000-7000-8000-0000000d2ffe", kind: "system", name: "summary", text: "A summary line" }],
      ext: { claudeCode: { recordType: "summary" } },
    });
    await store.saveSession(TEST_CONTEXT, plain);
    await store.saveSession(TEST_CONTEXT, summarised);

    await runAs(migrationRoleUrl(FIXTURE));
    await runAs(migrationRoleUrl(FIXTURE));

    const stamps = TEST_SESSION.turns.map((turn) => Date.parse(turn.createdAt));
    const expected = { created: new Date(Math.min(...stamps)).toISOString(), updated: new Date(Math.max(...stamps)).toISOString() };
    const rows = await queryRows<{ id: string; created: Date; updated: Date }>(owner!,
      `SELECT id, "capturedCreatedAt" AS created, "capturedUpdatedAt" AS updated FROM sessions ORDER BY id`);
    expect(rows.map((row) => ({ id: row.id, created: new Date(row.created).toISOString(), updated: new Date(row.updated).toISOString() }))).toEqual([
      { id: plain.id, ...expected },
      { id: summarised.id, ...expected },
    ]);
    const forced = await queryRows<{ relforcerowsecurity: boolean }>(owner!,
      `SELECT relforcerowsecurity FROM pg_class WHERE relname IN ('sessions', 'turns')`);
    expect(forced.every((row) => row.relforcerowsecurity)).toBe(true);
  });
});

async function runAs(url: string): Promise<void> {
  const connection = new DataSource({ type: "postgres", url, entities: [], synchronize: false });
  await connection.initialize();
  const queryRunner = connection.createQueryRunner();
  try {
    await queryRunner.startTransaction();
    try {
      await new SessionActivityDates1700000025000().up(queryRunner);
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
