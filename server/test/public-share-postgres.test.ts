import type { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TenantContext } from "../src/archive-store.js";
import { uuidV7 } from "../src/ids.js";
import { PostgresPublicShareStore } from "../src/public-shares/public-share.postgres.js";
import { DEFAULT_PUBLIC_OPTIONS, type PublicShareRecord } from "../src/public-shares/public-share.records.js";
import { MemoryPublicShareStore, type PublicShareStore } from "../src/public-shares/public-share.store.js";
import { TEST_CONTEXT } from "./fixtures/archive.js";
import { dockerAvailable, PostgresFixture, seedAccount, startPostgres, stopPostgres } from "./helpers/postgres.js";

/** The public page store, against both implementations, with one set of expectations. */
const usePostgres = process.env.MEMOAR_TEST_POSTGRES !== "0" && dockerAvailable();
const FIXTURE = new PostgresFixture("memoar-public-share-test");
const other: TenantContext = {
  tenantId: "0191cafe-0000-7000-8000-0000000000e1", userId: "0191cafe-0000-7000-8000-0000000000e2", scopes: ["*"], authType: "dev",
};

let dataSource: DataSource | null = null;

beforeAll(async () => {
  if (!usePostgres) return;
  dataSource = await startPostgres(FIXTURE);
  await seedAccount(dataSource, { userId: TEST_CONTEXT.userId, tenantId: TEST_CONTEXT.tenantId, email: "owner@example.test" });
}, 300_000);

afterAll(async () => { await stopPostgres(dataSource, FIXTURE); });

function share(slug: string): PublicShareRecord {
  const now = new Date().toISOString();
  return {
    id: uuidV7(), tenantId: TEST_CONTEXT.tenantId, sessionId: "0191cafe-0000-7000-8000-00000000d001", slug,
    status: "active", options: DEFAULT_PUBLIC_OPTIONS,
    snapshot: { title: "t", agent: "codex", project: null, createdAt: now, updatedAt: now, turnCount: 0, tokens: { input: 0, output: 0 }, models: [], turns: [] },
    createdAt: now, publishedAt: now, expiresAt: null, viewCount: 0,
  };
}

const implementations: { name: string; skip: boolean; create: () => PublicShareStore }[] = [
  { name: "memory", skip: false, create: () => new MemoryPublicShareStore() },
  { name: "postgres", skip: !usePostgres, create: () => new PostgresPublicShareStore(dataSource!) },
];

for (const implementation of implementations) {
  (implementation.skip ? describe.skip : describe)(`public share store (${implementation.name})`, () => {
    it("finds a share by slug from no tenant, and counts views", async () => {
      const store = implementation.create();
      const saved = share(`slug-${implementation.name}-1`);
      await store.save(TEST_CONTEXT, saved);
      const found = await store.findBySlug(saved.slug);
      expect(found?.snapshot?.title).toBe("t");
      await store.recordView(found!);
      await store.recordView(found!);
      expect((await store.get(TEST_CONTEXT, saved.id))?.viewCount).toBe(2);
      expect(await store.findBySlug("missing")).toBeNull();
    });

    it("keeps one tenant's pages out of another's list", async () => {
      const store = implementation.create();
      const saved = share(`slug-${implementation.name}-2`);
      await store.save(TEST_CONTEXT, saved);
      expect((await store.list(other)).map((row) => row.id)).not.toContain(saved.id);
      expect(await store.get(other, saved.id)).toBeNull();
      expect((await store.list(TEST_CONTEXT)).map((row) => row.id)).toContain(saved.id);
    });

    it("clears the snapshot on unpublish", async () => {
      const store = implementation.create();
      const saved = share(`slug-${implementation.name}-3`);
      await store.save(TEST_CONTEXT, saved);
      await store.save(TEST_CONTEXT, { ...saved, status: "unpublished", snapshot: null });
      const found = await store.findBySlug(saved.slug);
      expect(found?.status).toBe("unpublished");
      expect(found?.snapshot).toBeNull();
    });
  });
}
