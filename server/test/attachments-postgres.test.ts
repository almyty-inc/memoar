import { createHash } from "node:crypto";
import type { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Turn } from "../libs/canonical/src/generated.js";
import type { ArchivedSession, RawArtifactRecord, TenantContext } from "../src/archive-store.js";
import { PostgresArchiveStore } from "../src/postgres-archive-store.js";
import { SessionsService } from "../src/sessions.js";
import { TEST_CONTEXT, TEST_SESSION } from "./fixtures/archive.js";
import { dockerAvailable, PostgresFixture, queryRows, seedAccount, startPostgres, stopPostgres } from "./helpers/postgres.js";

/** The attachment lookup and its migration against a real Postgres, under row-level security. */
const usePostgres = process.env.MEMOAR_TEST_POSTGRES !== "0" && dockerAvailable();
const suite = usePostgres ? describe : describe.skip;
const FIXTURE = new PostgresFixture("memoar-attachments-test");
const OTHER: TenantContext = { ...TEST_CONTEXT, tenantId: "01a01900-0000-7000-8000-0000000000b1", userId: "01a01900-0000-7000-8000-0000000000b1" };
const SESSION_ID = "01a01900-0000-7000-8000-00000000a001";
const ARCHIVED = "01a01900-0000-7000-8000-00000000a004";
const MISSING = "01a01900-0000-7000-8000-00000000a005";

let dataSource: DataSource | null = null;
let store: PostgresArchiveStore;

function artifact(context: TenantContext, id: string, source: string, sourcePath: string, capturedAt: string, extra: Partial<RawArtifactRecord> = {}): RawArtifactRecord {
  const sha256 = createHash("sha256").update(id).digest("hex");
  return {
    id, tenantId: context.tenantId, sessionIds: [], sha256, size: 4, objectKey: `tenants/${context.tenantId}/raw/${sha256}`,
    status: "stored_attachment", source, sourcePath, capturedAt, diagnostic: null, ...extra,
  };
}

beforeAll(async () => {
  if (!usePostgres) return;
  dataSource = await startPostgres(FIXTURE);
  await seedAccount(dataSource, { userId: TEST_CONTEXT.userId, tenantId: TEST_CONTEXT.tenantId, email: "attachments@example.test" });
  await seedAccount(dataSource, { userId: OTHER.userId, tenantId: OTHER.tenantId, email: "attachments-other@example.test" });
  store = new PostgresArchiveStore(dataSource);
  const session: ArchivedSession = {
    ...TEST_SESSION,
    id: SESSION_ID,
    source: { ...TEST_SESSION.source, vendor: "openai", tool: "chatgpt-web", nativeSessionId: "attachments-chat" },
    turns: [{
      id: "01a01900-0000-7000-8000-00000000a003", ordinal: 0, parentId: null, role: "user", createdAt: "2026-12-01T10:00:00.000Z",
      blocks: [
        { id: ARCHIVED, kind: "attachment", name: "a.pdf", mimeType: "application/pdf", artifactRef: "file-a", data: { referenceOnly: true } },
        { id: MISSING, kind: "attachment", name: "b.png", artifactRef: "file-b", data: { referenceOnly: true } },
      ],
    }],
  };
  await store.saveSession(TEST_CONTEXT, session);
  await store.saveRawArtifact(TEST_CONTEXT, artifact(TEST_CONTEXT, "01a01900-0000-7000-8000-0000000000f1", "chatgpt-web-file", "chatgpt-web/acct/files/file-a", "2026-12-01T00:00:00.000Z"));
  await store.saveRawArtifact(TEST_CONTEXT, artifact(TEST_CONTEXT, "01a01900-0000-7000-8000-0000000000f2", "chatgpt-web-file@v1", "chatgpt-web/acct/files/file-a", "2026-12-02T00:00:00.000Z", {
    contentType: "application/pdf", fileName: "ä.pdf",
  }));
  await store.saveRawArtifact(TEST_CONTEXT, artifact(TEST_CONTEXT, "01a01900-0000-7000-8000-0000000000f3", "claude-web-file", "claude-web/acct/files/file-b", "2026-12-03T00:00:00.000Z"));
  await store.saveRawArtifact(TEST_CONTEXT, artifact(TEST_CONTEXT, "01a01900-0000-7000-8000-0000000000f4", "chatgpt-web-file", "chatgpt-web/acct/files/xfile-b", "2026-12-03T00:00:00.000Z"));
  await store.saveRawArtifact(OTHER, artifact(OTHER, "01a01900-0000-7000-8000-0000000000f5", "chatgpt-web-file", "chatgpt-web/acct/files/file-b", "2026-12-03T00:00:00.000Z"));
}, 180_000);

afterAll(async () => { await stopPostgres(dataSource, FIXTURE); });

suite("attachment files in Postgres", () => {
  it("adds the file columns and the lookup index", async () => {
    const columns = await queryRows<{ column_name: string }>(dataSource!, `SELECT column_name FROM information_schema.columns WHERE table_name = 'raw_artifacts'`);
    expect(columns.map((row) => row.column_name)).toEqual(expect.arrayContaining(["contentType", "fileName"]));
    const index = await queryRows<{ indexname: string }>(dataSource!, `SELECT indexname FROM pg_indexes WHERE tablename = 'raw_artifacts'`);
    expect(index.map((row) => row.indexname)).toContain("IDX_raw_artifacts_attachment_files");
  });

  it("finds the newest file per id from one source of one tenant, by exact path suffix", async () => {
    const found = await store.findAttachmentFiles(TEST_CONTEXT, "chatgpt-web-file", ["file-a", "file-b", "file-a"]);
    expect([...found.keys()]).toEqual(["file-a"]);
    expect(found.get("file-a")).toMatchObject({ id: "01a01900-0000-7000-8000-0000000000f2", contentType: "application/pdf", fileName: "ä.pdf", status: "stored_attachment" });
    expect((await store.getRawArtifact(TEST_CONTEXT, found.get("file-a")!.sha256))?.fileName).toBe("ä.pdf");
  });

  it("finds a session's block and the tool that captured it, never another tenant's", async () => {
    expect(await store.findSessionBlock(TEST_CONTEXT, SESSION_ID, ARCHIVED)).toEqual({
      sessionId: SESSION_ID, tool: "chatgpt-web",
      block: { kind: "attachment", artifactRef: "file-a", name: "a.pdf", mimeType: "application/pdf" },
    });
    expect(await store.findSessionBlock(OTHER, SESSION_ID, ARCHIVED)).toBeNull();
  });

  it("marks attachment blocks archived when the session is read", async () => {
    const chunk = await new SessionsService(store).getChunk(TEST_CONTEXT, SESSION_ID);
    const blocks = (chunk.turns as Turn[]).flatMap((turn) => turn.blocks);
    expect(blocks.map((block) => [block.id, block.data?.archived])).toEqual([[ARCHIVED, true], [MISSING, false]]);
  });
});
