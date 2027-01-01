import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { ArchivedSession, TenantContext } from "../src/archive-store.js";
import { DevArchiveStore } from "../src/dev-archive-store.js";
import { DefaultPipelineSeedFactory, FormatDetector, IngestPipeline, MemoryObjectStorage, SecretScanner } from "../src/ingest.js";
import { ParserRegistry } from "../libs/parsers/src/index.js";

// Every value below is invented.
const context: TenantContext = {
  tenantId: "0191cafe-0000-7000-8000-0000000000c1",
  userId: "0191cafe-0000-7000-8000-0000000000c2",
  scopes: ["ingest:write"],
  authType: "machine",
  machineId: "0191cafe-0000-7000-8000-0000000000c3",
};

function composerDatabase(): Uint8Array {
  const directory = mkdtempSync(join(tmpdir(), "memoar-recall-hook-"));
  const path = join(directory, "state.vscdb");
  try {
    const database = new DatabaseSync(path);
    database.exec("CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value BLOB)");
    database.prepare("INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)").run("composerData:native-recall", JSON.stringify({
      composerId: "native-recall",
      name: "Queue decision",
      conversation: [{
        bubbleId: "0191cafe-0000-7000-8000-0000000000c400",
        parentBubbleId: null,
        role: "user",
        createdAt: "2026-08-20T00:00:00.000Z",
        blocks: [{ id: "0191cafe-0000-7000-8000-0000000000c401", kind: "text", text: "We decided the worker keeps the nightly queue." }],
      }],
    }));
    database.close();
    return readFileSync(path);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function storedArtifact(store: DevArchiveStore, objects: MemoryObjectStorage): Promise<string> {
  const bytes = composerDatabase();
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const objectKey = `tenants/${context.tenantId}/raw/${sha256}`;
  await objects.put(objectKey, bytes);
  await store.saveRawArtifact(context, {
    id: "0191cafe-0000-7000-8000-0000000000c5", tenantId: context.tenantId, sessionIds: [], sha256, size: bytes.byteLength,
    objectKey, status: "stored", source: "cursor", sourcePath: "recall/state.vscdb", capturedAt: "2026-08-20T00:00:00.000Z", diagnostic: null,
  });
  return sha256;
}

function pipelineWith(store: DevArchiveStore, objects: MemoryObjectStorage, run: (session: ArchivedSession) => Promise<unknown>): IngestPipeline {
  return new IngestPipeline(store, objects, new ParserRegistry(), new FormatDetector(), new SecretScanner(), new DefaultPipelineSeedFactory(), null, { run: (_context, session) => run(session) });
}

describe("the ingest pipeline's candidate pass", () => {
  it("runs on every saved session, with its redaction status", async () => {
    const store = new DevArchiveStore();
    const objects = new MemoryObjectStorage();
    const seen: ArchivedSession[] = [];
    const outcome = await pipelineWith(store, objects, (session) => (seen.push(session), Promise.resolve())).process(context, await storedArtifact(store, objects));
    expect(outcome.status).toBe("parsed");
    expect(seen.map((session) => session.id)).toEqual(outcome.sessionIds);
    expect(seen[0]!.redactionStatus).toBe("clear");
  });

  it("never fails a capture when the decider fails", async () => {
    const store = new DevArchiveStore();
    const objects = new MemoryObjectStorage();
    const outcome = await pipelineWith(store, objects, () => Promise.reject(new Error("decider_unavailable"))).process(context, await storedArtifact(store, objects));
    expect(outcome.status).toBe("parsed");
    expect(outcome.sessionIds).toHaveLength(1);
  });
});
