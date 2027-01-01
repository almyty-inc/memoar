import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArchivedSession } from "../src/archive-store.js";
import { ENTITIES } from "../src/entities.js";
import { PostgresArchiveStore } from "../src/postgres-archive-store.js";
import { CandidatePass } from "../src/recall/candidate-pass.js";
import { candidatePassFromEnv } from "../src/recall/candidate-pass-from-env.js";
import { RulesDecider } from "../src/recall/deciders/rules.js";
import { repoKey } from "../src/recall/scope.js";
import type { CandidateScope } from "../src/recall/store.js";
import { PostgresRecallCandidateStore } from "../src/store/postgres/recall-candidates.js";
import { TenantRunner } from "../src/store/postgres/runner.js";
import { TEST_CONTEXT, TEST_SESSION } from "./fixtures/archive.js";
import { appRoleUrl, dockerAvailable, PostgresFixture, queryRows, seedAccount, startPostgres, stopPostgres } from "./helpers/postgres.js";

const usePostgres = process.env.MEMOAR_TEST_POSTGRES !== "0" && dockerAvailable();
const suite = usePostgres ? describe : describe.skip;
const FIXTURE = new PostgresFixture("memoar-recall-candidates-test");
const OTHER = { ...TEST_CONTEXT, tenantId: "0191cafe-0000-7000-8000-0000000000e1", userId: "0191cafe-0000-7000-8000-0000000000e1" };

const WORKSPACE_SCOPE = { tier: "workspace", workspace: "/workspace/memoar", repoKey: null } as const;

let owner: DataSource | null = null;
let app: DataSource | null = null;
let archive: PostgresArchiveStore;
let candidates: PostgresRecallCandidateStore;

const hex = (value: number, width = 12): string => value.toString(16).padStart(width, "0");

/** A synthetic session in one workspace, one turn per text, a minute apart from `start`. */
function sessionOf(
  index: number, start: string, texts: readonly string[], redactionStatus: "clear" | "findings" = "clear", workspace?: ArchivedSession["workspace"],
): ArchivedSession {
  const base = structuredClone(TEST_SESSION);
  const prefix = `01c0${hex(index, 4)}`;
  return {
    ...base,
    id: `${prefix}-0000-7000-8000-000000000000`,
    title: `Recall fixture ${index}`,
    summary: "",
    redactionStatus,
    ...(workspace ? { workspace } : {}),
    source: { ...base.source, nativeSessionId: `recall-${index}` },
    turns: texts.map((text, ordinal) => ({
      id: `${prefix}-0001-7000-8000-${hex(ordinal)}`,
      ordinal,
      parentId: null,
      role: ordinal % 2 ? "assistant" : "user",
      createdAt: new Date(Date.parse(start) + ordinal * 60_000).toISOString(),
      blocks: [{ id: `${prefix}-0002-7000-8000-${hex(ordinal)}`, kind: "text", text }],
    })),
  };
}

/** Long enough that each text is a passage of its own. */
const pad = (text: string): string => `${text} ${"Context sentence about the surrounding work. ".repeat(32)}`;

const first = sessionOf(1, "2026-10-01T09:00:00Z", [
  pad("We decided the worker uses the nightly queue for passage backfills, see server/src/worker.ts."),
  pad("ok, running the build again and reading the log output"),
]);
const second = sessionOf(2, "2026-11-01T09:00:00Z", [
  pad("We decided the worker no longer uses the nightly queue for passage backfills."),
]);
const secret = sessionOf(3, "2026-11-02T09:00:00Z", [pad("We decided to rotate the deploy key.")], "findings");
// The same repository in a worktree: reached by the related tier only.
const worktree = sessionOf(4, "2026-11-03T09:00:00Z", [pad("We decided the worktree build uses the shared cache.")], "clear",
  { path: "/workspace/memoar/.claude/worktrees/feature", gitRemote: "git@example.invalid:memoarhq/memoar.git", branch: "feature" });
// Web chats without a workspace: candidates all the same, compared across the archive.
const chat = sessionOf(5, "2026-11-04T09:00:00Z", [pad("We decided the travel budget uses the yearly plan.")], "clear", { path: "/memoar/no-workspace" });
const laterChat = sessionOf(6, "2026-11-20T09:00:00Z", [pad("We decided the travel budget no longer uses the yearly plan.")], "clear", { path: "/memoar/no-workspace" });

beforeAll(async () => {
  if (!usePostgres) return;
  owner = await startPostgres(FIXTURE);
  await seedAccount(owner, { userId: TEST_CONTEXT.userId, tenantId: TEST_CONTEXT.tenantId, email: "recall@example.test" });
  await seedAccount(owner, { userId: OTHER.userId, tenantId: OTHER.tenantId, email: "recall-other@example.test" });
  // Everything below runs as the least-privilege role, under the tenant policies.
  app = new DataSource({ type: "postgres", url: appRoleUrl(FIXTURE), entities: [...ENTITIES], synchronize: false });
  await app.initialize();
  archive = new PostgresArchiveStore(app);
  candidates = new PostgresRecallCandidateStore(new TenantRunner(app));
  for (const session of [first, second, secret, worktree, chat, laterChat]) await archive.saveSession(TEST_CONTEXT, session);
}, 180_000);

afterAll(async () => {
  if (app?.isInitialized) await app.destroy();
  await stopPostgres(owner, FIXTURE);
});

suite("recall candidates in Postgres", () => {
  it("judges a session's passages once and keeps where and when each was written", async () => {
    const pass = new CandidatePass(candidates, new RulesDecider());
    const result = await pass.run(TEST_CONTEXT, first);
    expect(result).toMatchObject({ candidates: 1, remaining: 0 });
    expect(result.judged).toBeGreaterThanOrEqual(2);
    expect((await pass.run(TEST_CONTEXT, first)).judged).toBe(0);
    const rows = await queryRows<{ role: string; workspace: string; branch: string; files: string[]; writtenAt: Date; turnStart: number }>(
      owner!, `SELECT role, workspace, branch, files, "writtenAt", "turnStart" FROM recall_candidates WHERE "sessionId" = $1 AND role <> 'none'`, [first.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ role: "decision", workspace: "/workspace/memoar", branch: "main", files: ["server/src/worker.ts"], turnStart: 0 });
    expect(new Date(rows[0]!.writtenAt).toISOString()).toBe("2026-10-01T09:00:00.000Z");
  });

  it("marks the older decision stale when a later session in the workspace replaces it", async () => {
    const pass = new CandidatePass(candidates, new RulesDecider());
    expect((await pass.run(TEST_CONTEXT, second)).superseded).toBe(1);
    const listed = await candidates.candidates(TEST_CONTEXT, {
      ...pass.key, scope: WORKSPACE_SCOPE, before: "2027-01-01T00:00:00Z", after: "2026-01-01T00:00:00Z", limit: 10, includeStale: true,
    });
    const older = listed.find((row) => row.sessionId === first.id)!;
    const newer = listed.find((row) => row.sessionId === second.id)!;
    expect(older).toMatchObject({ stale: true, staleBy: newer.id });
    expect(newer.stale).toBe(false);
    expect(newer.text).toContain("no longer uses the nightly queue");
    const fresh = await candidates.candidates(TEST_CONTEXT, { ...pass.key, scope: WORKSPACE_SCOPE, before: "2027-01-01T00:00:00Z", after: "2026-01-01T00:00:00Z", limit: 10, includeStale: false });
    expect(fresh.map((row) => row.sessionId)).toEqual([second.id]);
  });

  it("gives a session with secret findings no candidates", async () => {
    const result = await new CandidatePass(candidates, new RulesDecider()).run(TEST_CONTEXT, secret);
    expect(result.judged).toBe(0);
    const rows = await queryRows<{ count: number }>(owner!, `SELECT count(*)::int AS count FROM recall_candidates WHERE "sessionId" = $1`, [secret.id]);
    expect(rows[0]!.count).toBe(0);
  });

  it("re-judges cleanly under a new model revision and drops the old rows", async () => {
    const pass = new CandidatePass(candidates, new RulesDecider("rules-2"));
    await pass.run(TEST_CONTEXT, first);
    const revisions = await queryRows<{ modelRevision: string }>(owner!, `SELECT DISTINCT "modelRevision" FROM recall_candidates WHERE "sessionId" = $1`, [first.id]);
    expect(revisions.map((row) => row.modelRevision)).toEqual(["rules-2"]);
  });

  it("keeps one tenant's candidates from another", async () => {
    expect(await candidates.sessionSpans(OTHER, first.id)).toEqual([]);
    const listed = await candidates.candidates(OTHER, {
      mechanism: "rules", modelRevision: "rules-1", promptHash: new RulesDecider().promptHash,
      scope: WORKSPACE_SCOPE, before: "2027-01-01T00:00:00Z", after: "2026-01-01T00:00:00Z", limit: 10, includeStale: true,
    });
    expect(listed).toEqual([]);
    await candidates.markStale(OTHER, [{ id: "01c00002-0000-7000-8000-000000000000", staleBy: "01c00002-0000-7000-8000-000000000000" }]);
    expect(await candidates.pruneSession(OTHER, first.id, [])).toBe(0);
  });

  it("reaches wider scope tiers: the repository's worktrees, then the whole archive with web chats", async () => {
    const pass = new CandidatePass(candidates, new RulesDecider());
    for (const session of [worktree, chat, laterChat]) await pass.run(TEST_CONTEXT, session);
    const query = (scope: CandidateScope) => candidates.candidates(TEST_CONTEXT, {
      ...pass.key, scope, before: "2027-01-01T00:00:00Z", after: "2026-01-01T00:00:00Z", limit: 50, includeStale: true,
    });
    const repo = repoKey(TEST_SESSION.workspace);
    expect(repo).toBe(repoKey(worktree.workspace));
    const sessionsIn = async (scope: CandidateScope) => new Set((await query(scope)).map((row) => row.sessionId));
    expect(await sessionsIn(WORKSPACE_SCOPE)).not.toContain(worktree.id);
    expect(await sessionsIn({ tier: "related", workspace: "/workspace/memoar", repoKey: repo })).toContain(worktree.id);
    expect(await sessionsIn({ tier: "related", workspace: "/workspace/memoar", repoKey: repo })).not.toContain(chat.id);
    expect(await query({ tier: "related", workspace: "/memoar/no-workspace", repoKey: null })).toEqual([]);
    const archive = await sessionsIn({ tier: "archive", workspace: "/memoar/no-workspace", repoKey: null });
    // `first` was judged again under another revision above, so it is not under this key.
    for (const session of [second, worktree, chat, laterChat]) expect(archive).toContain(session.id);
    const chats = await query({ tier: "archive", workspace: "/memoar/no-workspace", repoKey: null });
    expect(chats.find((row) => row.sessionId === chat.id)).toMatchObject({ repoKey: null, stale: true, staleBy: chats.find((row) => row.sessionId === laterChat.id)!.id });
  });

  it("is built from the environment only when a decider is named", () => {
    expect(candidatePassFromEnv(app, null, {})).toBeNull();
    expect(candidatePassFromEnv(null, null, { MEMOAR_RECALL_DECIDER: "rules" })).toBeNull();
    expect(candidatePassFromEnv(app, null, { MEMOAR_RECALL_DECIDER: "rules" })?.key.mechanism).toBe("rules");
    expect(() => candidatePassFromEnv(app, null, { MEMOAR_RECALL_DECIDER: "rules", MEMOAR_RECALL_MOST_SPANS: "0" })).toThrow(/MOST_SPANS/u);
  });
});
