import type { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArchivedSession, ArchiveStore, TenantContext } from "../src/archive-store.js";
import { DevArchiveStore } from "../src/dev-archive-store.js";
import { PostgresArchiveStore } from "../src/postgres-archive-store.js";
import { applyProjectPatch } from "../src/store/projects.js";
import { TEST_SESSION } from "./fixtures/archive.js";
import { dockerAvailable, PostgresFixture, startPostgres, stopPostgres } from "./helpers/postgres.js";

/*
  Session figures, project paths and project overrides, against both stores.

  The Postgres store computes the figures in SQL and never loads the text, the
  memory store from the turns it holds. The same session has to give the same
  answer in both, or the web app shows different numbers in dev and in
  production.
*/

const FIXTURE = new PostgresFixture("memoar-projects-test");
const usePostgres = process.env.MEMOAR_TEST_POSTGRES !== "0" && dockerAvailable();
let dataSource: DataSource | null = null;

let tenants = 0;
/** A tenant of its own, so cases sharing one database never see each other's rows. */
function tenant(): TenantContext {
  tenants += 1;
  const id = `0191cafe-0000-7000-8000-7e${tenants.toString(16).padStart(10, "0")}`;
  return { tenantId: id, userId: id, scopes: ["*"], authType: "dev" };
}

beforeAll(async () => {
  if (!usePostgres) return;
  dataSource = await startPostgres(FIXTURE);
}, 180_000);

afterAll(async () => { await stopPostgres(dataSource, FIXTURE); });

function uuid(prefix: string, index: number): string {
  return `0191cafe-0000-7000-8000-${prefix}${index.toString(16).padStart(12 - prefix.length, "0")}`;
}

/** A session whose figures exercise every rule, with ids unique to `seed`. */
function workedSession(seed: string, overrides: Partial<ArchivedSession> = {}): ArchivedSession {
  let block = 0;
  const blocks = (items: Record<string, unknown>[]) => items.map((item) => ({ id: uuid(`${seed}b`, block++), ...item })) as ArchivedSession["turns"][number]["blocks"];
  const turns: ArchivedSession["turns"] = [
    { role: "user", createdAt: "2026-08-01T10:00:00.000Z", blocks: blocks([{ kind: "text", text: "Fix the parser" }]) },
    { role: "assistant", createdAt: "2026-08-01T10:10:00.000Z", model: "gpt-5", tokens: { input: 10, output: 5, cacheRead: 100 }, blocks: blocks([
      { kind: "tool_call", name: "Edit", data: { file_path: "/repo/a.ts" } },
      { kind: "tool_call", name: "MultiEdit", data: { file_path: "", filePath: "/repo/c.ts" } },
      { kind: "tool_call", name: "Read", data: { file_path: "/repo/read-only.ts" } },
      { kind: "tool_call", name: "Edit", data: { file_path: 42 } },
      { kind: "diff", text: "@@", data: { path: "/repo/d.ts" } },
    ]) },
    { role: "user", createdAt: "2026-08-01T10:25:00.000Z", blocks: blocks([{ kind: "text", text: "This session is being continued from a previous conversation." }]) },
    { role: "system", createdAt: "2026-08-01T12:25:00.000Z", blocks: blocks([{ kind: "system", text: "Context COMPACTED" }]) },
    { role: "user", createdAt: "2026-08-01T12:30:30.000Z", blocks: blocks([{ kind: "text", text: " \n\t " }]) },
    { role: "assistant", createdAt: "2026-08-01T12:31:00.000Z", model: "claude-opus", tokens: { input: 1, output: 2 }, blocks: blocks([
      { kind: "tool_call", name: "write_file", data: { path: "/repo/a.ts" } },
      { kind: "text", text: "Done." },
    ]) },
  ].map((turn, index) => ({ id: uuid(`${seed}a`, index), ordinal: index, parentId: null, ...turn } as ArchivedSession["turns"][number]));
  return {
    ...TEST_SESSION,
    id: uuid(`${seed}0`, 1),
    source: { ...TEST_SESSION.source, nativeSessionId: `stats-${seed}` },
    turns,
    ...overrides,
  };
}

const implementations: { name: string; skip: boolean; create: () => ArchiveStore }[] = [
  { name: "memory", skip: false, create: () => new DevArchiveStore() },
  { name: "postgres", skip: !usePostgres, create: () => new PostgresArchiveStore(dataSource!) },
];

for (const implementation of implementations) {
  const suite = implementation.skip ? describe.skip : describe;

  suite(`session stats and projects: ${implementation.name}`, () => {
    it("computes the figures of a whole session, and none for another tenant", async () => {
      const store = implementation.create();
      const [alice, bob] = [tenant(), tenant()];
      const session = workedSession("e1");
      await store.saveSession(alice, session);
      expect(await store.sessionStats(alice, session.id)).toEqual({
        turns: 6,
        userPrompts: 1,
        toolCalls: 5,
        compactions: 2,
        filesTouched: 3,
        firstTurnAt: "2026-08-01T10:00:00.000Z",
        lastTurnAt: "2026-08-01T12:31:00.000Z",
        spanMinutes: 151,
        // 10 + 15 + 5.5 + 0.5, with the two-hour pause left out.
        activeMinutes: 31,
        tokens: { input: 11, output: 7, cacheRead: 100 },
        models: ["gpt-5", "claude-opus"],
        activity: [1, 1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3],
      });
      expect(await store.sessionStats(bob, session.id)).toBeNull();
      expect(await store.sessionStats(alice, uuid("ff", 1))).toBeNull();
    });

    it("matches a session in any of several workspaces, and still takes one", async () => {
      const store = implementation.create();
      const alice = tenant();
      const paths = ["/work/Alpha", "/work/beta", "/work/gamma"];
      for (const [index, path] of paths.entries()) {
        await store.saveSession(alice, workedSession(`f${index}`, { workspace: { path } }));
      }
      const listed = async (workspace: string | string[]) =>
        (await store.listSessionHeaders(alice, { limit: 10, workspace })).items.map((item) => item.workspace.path).sort();
      expect(await listed(["alpha", "GAMMA"])).toEqual(["/work/Alpha", "/work/gamma"]);
      expect(await listed("beta")).toEqual(["/work/beta"]);
      expect(await listed([])).toEqual(paths);
    });

    it("sums sessions per workspace path, most recent first", async () => {
      const store = implementation.create();
      const [alice, bob] = [tenant(), tenant()];
      await store.saveSession(alice, workedSession("a1", { workspace: { path: "/work/one", branch: "main" }, updatedAt: "2026-08-02T00:00:00.000Z", tokenTotals: { input: 5, output: 7 } }));
      await store.saveSession(alice, workedSession("a2", {
        workspace: { path: "/work/one", branch: "feature" }, updatedAt: "2026-08-03T00:00:00.000Z", tokenTotals: { input: 1, output: 2, cacheRead: 50 },
        source: { ...TEST_SESSION.source, tool: "claude-code", nativeSessionId: "a2" },
      }));
      await store.saveSession(alice, workedSession("a3", { workspace: { path: "/work/two", branch: "" }, updatedAt: "2026-08-01T00:00:00.000Z" }));
      await store.saveSession(bob, workedSession("a4", { workspace: { path: "/work/bob" } }));
      expect(await store.listProjectPaths(alice)).toEqual([
        { path: "/work/one", sessions: 2, lastActivityAt: "2026-08-03T00:00:00.000Z", agents: ["claude-code", "codex"], tokenCount: 15, branches: ["feature", "main"] },
        { path: "/work/two", sessions: 1, lastActivityAt: "2026-08-01T00:00:00.000Z", agents: ["codex"], tokenCount: 940, branches: [] },
      ]);
    });

    it("upserts an override and keeps it to its tenant", async () => {
      const store = implementation.create();
      const [alice, bob] = [tenant(), tenant()];
      const key = "github.com/example/repo#with/slashes";
      const first = await store.updateProjectOverride(alice, key, (current) => {
        expect(current).toBeNull();
        return applyProjectPatch(key, current, { displayName: "Repo", addAliases: ["/a", "/b"] }, new Date("2026-08-01T00:00:00.000Z"));
      });
      expect(first).toEqual({ key, displayName: "Repo", aliases: ["/a", "/b"], hidden: false, updatedAt: "2026-08-01T00:00:00.000Z" });
      await store.updateProjectOverride(alice, key, (current) =>
        applyProjectPatch(key, current, { displayName: null, removeAliases: ["/a"], addAliases: ["/c"], hidden: true }, new Date("2026-08-02T00:00:00.000Z")));
      expect(await store.listProjectOverrides(alice)).toEqual([
        { key, displayName: null, aliases: ["/b", "/c"], hidden: true, updatedAt: "2026-08-02T00:00:00.000Z" },
      ]);
      expect(await store.listProjectOverrides(bob)).toEqual([]);
    });

    it("stores nothing when the change refuses", async () => {
      const store = implementation.create();
      const alice = tenant();
      await expect(store.updateProjectOverride(alice, "refused", () => { throw new Error("no"); })).rejects.toThrow("no");
      expect((await store.listProjectOverrides(alice)).map((item) => item.key)).not.toContain("refused");
    });
  });
}
