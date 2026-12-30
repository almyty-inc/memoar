import type { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArchiveStore, ArchivedSession, TenantContext } from "../src/archive-store.js";
import { DevArchiveStore } from "../src/dev-archive-store.js";
import { PostgresArchiveStore } from "../src/postgres-archive-store.js";
import { workspaceMatches } from "../src/store/context.js";
import { TEST_SESSION } from "./fixtures/archive.js";
import { dockerAvailable, seedAccount, startPostgres, stopPostgres } from "./helpers/postgres.js";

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

function session(id: string, path: string): ArchivedSession {
  return { ...structuredClone(TEST_SESSION), id, workspace: { path }, turns: [] };
}

/**
 * Web chats and imports have no project and carry "/memoar/no-workspace" or
 * "/memoar/imports". A filter for the project "memoar" matched all of them.
 */
describe("workspace filter", () => {
  it("leaves the paths of sessions without a project to a filter that names them", () => {
    expect(workspaceMatches("/Users/me/workspace/memoar", ["memoar"])).toBe(true);
    expect(workspaceMatches("/memoar/no-workspace", ["memoar"])).toBe(false);
    expect(workspaceMatches("/memoar/imports", ["Memoar"])).toBe(false);
    expect(workspaceMatches("/memoar/no-workspace", ["/memoar/no-workspace"])).toBe(true);
  });

  const implementations: { name: string; skip: boolean; create: () => ArchiveStore }[] = [
    { name: "memory", skip: false, create: () => new DevArchiveStore() },
    { name: "postgres", skip: !usePostgres, create: () => new PostgresArchiveStore(dataSource!) },
  ];
  for (const implementation of implementations) {
    (implementation.skip ? it.skip : it)(`lists the project and not the web chats: ${implementation.name}`, async () => {
      const store = implementation.create();
      const project = session("0191cafe-0000-7000-8000-0000d0000001", "/Users/me/workspace/memoar");
      const chat = session("0191cafe-0000-7000-8000-0000d0000002", "/memoar/no-workspace");
      for (const each of [project, chat]) await store.saveSession(dana, each);

      expect((await store.listSessionHeaders(dana, { limit: 10, workspace: "memoar" })).items.map((item) => item.id)).toEqual([project.id]);
      expect((await store.listSessionHeaders(dana, { limit: 10, workspace: "/memoar/no-workspace" })).items.map((item) => item.id)).toEqual([chat.id]);
    });
  }
});
