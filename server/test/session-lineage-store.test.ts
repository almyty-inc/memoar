import type { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArchiveStore, ArchivedSession, TenantContext } from "../src/archive-store.js";
import { DevArchiveStore } from "../src/dev-archive-store.js";
import { PostgresArchiveStore } from "../src/postgres-archive-store.js";
import { TEST_SESSION } from "./fixtures/archive.js";
import { dockerAvailable, seedAccount, startPostgres, stopPostgres } from "./helpers/postgres.js";

/*
  What the list needs from a store to group sessions: the lineage columns of
  every session, a filter that leaves sessions out before counting, and the
  compaction markers of each row. Both stores must answer alike.
*/

const dana: TenantContext = {
  tenantId: "0191cafe-0000-7000-8000-0000000000d1",
  userId: "0191cafe-0000-7000-8000-0000000000d2",
  scopes: ["*"],
  authType: "dev",
};

const usePostgres = process.env.MEMOAR_TEST_POSTGRES !== "0" && dockerAvailable();
let dataSource: DataSource | null = null;

beforeAll(async () => {
  if (usePostgres) {
    dataSource = await startPostgres();
    await seedAccount(dataSource, { userId: dana.userId, tenantId: dana.tenantId, email: "dana@example.test" });
  }
}, 180_000);

afterAll(async () => { await stopPostgres(dataSource); });

function session(prefix: string, index: number, updatedAt: string, ext?: Record<string, unknown>, compacted = false): ArchivedSession {
  const base = structuredClone(TEST_SESSION);
  const id = `${prefix}${index.toString(16).padStart(4, "0")}`;
  const turns = base.turns.map((turn, turnIndex) => ({
    ...turn,
    id: `${prefix.slice(0, -4)}a${index.toString(16).padStart(2, "0")}${turnIndex.toString(16).padStart(5, "0")}`,
    parentId: null,
    blocks: turn.blocks.map((block, blockIndex) => ({ ...block, id: `${prefix.slice(0, -4)}b${index.toString(16).padStart(2, "0")}${(turnIndex * 16 + blockIndex).toString(16).padStart(5, "0")}` })),
  }));
  if (compacted) {
    turns.push({
      id: `${prefix.slice(0, -4)}c${index.toString(16).padStart(2, "0")}00000`, ordinal: turns.length, parentId: null, role: "system", createdAt: base.turns[0]!.createdAt,
      blocks: [{ id: `${prefix.slice(0, -4)}d${index.toString(16).padStart(2, "0")}00000`, kind: "system", name: "compact_boundary", text: "Conversation compacted" }],
    });
  }
  return {
    ...base, id, updatedAt, turns,
    source: { ...base.source, nativeSessionId: `native-${prefix}-${index}` },
    ...(ext ? { ext } : {}),
  };
}

const implementations: { name: string; skip: boolean; prefix: string; create: () => ArchiveStore }[] = [
  { name: "memory", skip: false, prefix: "0191cafe-0000-7000-8000-00001111", create: () => new DevArchiveStore() },
  { name: "postgres", skip: !usePostgres, prefix: "0191cafe-0000-7000-8000-00002222", create: () => new PostgresArchiveStore(dataSource!) },
];

for (const implementation of implementations) {
  const suite = implementation.skip ? describe.skip : describe;
  suite(`session lineage in the store: ${implementation.name}`, () => {
    it("reads lineage rows, leaves excluded ids out of pages and totals, and counts compactions", async () => {
      const store = implementation.create();
      const { prefix } = implementation;
      const parent = session(prefix, 1, "2026-08-03T00:00:00.000Z", undefined, true);
      const child = session(prefix, 2, "2026-08-02T00:00:00.000Z", { claudeCode: { parentNativeSessionId: `native-${prefix}-1`, agentId: "a1" }, rawArtifactId: "x" });
      const other = session(prefix, 3, "2026-08-01T00:00:00.000Z");
      for (const each of [parent, child, other]) await store.saveSession(dana, each);

      const rows = await store.sessionLineageRows(dana);
      const byId = new Map(rows.map((row) => [row.id, row]));
      expect(byId.get(child.id)).toEqual({
        id: child.id, tool: child.source.tool, machineId: child.source.machineId, workspace: child.workspace.path,
        nativeSessionId: `native-${prefix}-2`, createdAt: child.createdAt, updatedAt: child.updatedAt,
        ext: { claudeCode: { parentNativeSessionId: `native-${prefix}-1`, agentId: "a1" } },
      });
      expect(byId.get(parent.id)!.ext, "only the lineage namespaces are read").toBeNull();

      const first = await store.listSessionHeaders(dana, { limit: 1, excludeIds: [child.id] });
      expect(first.total).toBe(2);
      expect(first.items.map((item) => [item.id, item.compactions])).toEqual([[parent.id, 1]]);
      const rest = await store.listSessionHeaders(dana, { limit: 1, cursor: first.nextCursor!, excludeIds: [child.id] });
      expect(rest.items.map((item) => [item.id, item.compactions])).toEqual([[other.id, 0]]);
      expect(rest.nextCursor).toBeNull();
    });
  });
}
