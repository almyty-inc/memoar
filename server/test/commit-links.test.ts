import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArchiveStore } from "../src/archive-store.js";
import { isCommitPrefix, isReviewUrl, normalizeReviewUrl, turnRangeOf } from "../src/store/commit-links.js";
import { ARCHIVE_STORE } from "../src/tokens.js";
import { FIXTURE_SESSION_ID, arr, obj, startTestApi, type TestApi } from "./helpers/http-app.js";

// Synthetic ids only: no real repository, commit or review appears here.
const SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER_SHA = "fedcba9876543210fedcba9876543210fedcba98";
const REVIEW = "https://git.example.test/acme/widget/pull/42";
const NATIVE = "memoar-test-archive-parser";

function link(overrides: Record<string, unknown> = {}) {
  return {
    tool: "codex", nativeSessionId: NATIVE, commitSha: SHA,
    repository: "https://user:secret@git.example.test/acme/widget.git",
    committedAt: "2026-08-17T09:10:00.000Z",
    turnsFrom: "2026-08-17T09:00:00.000Z", turnsTo: "2026-08-17T09:08:00.000Z",
    files: [{ path: "src/widget.ts", ranges: [{ startLine: 3, endLine: 9 }] }],
    pullRequests: [`${REVIEW}/files`], origin: "detected",
    trace: {
      version: "0.1.0", id: "0191cafe-0000-7000-8000-0000000000aa", timestamp: "2026-08-17T09:10:00.000Z",
      vcs: { type: "git", revision: SHA }, files: [], "x-unknown": { kept: true },
    },
    ...overrides,
  };
}

describe("commit link helpers", () => {
  it("recognizes commit prefixes and review URLs and normalizes the tab a browser was on", () => {
    expect(isCommitPrefix("0123abc")).toBe(true);
    expect(isCommitPrefix("0123ab")).toBe(false);
    expect(isCommitPrefix("release")).toBe(false);
    expect(isReviewUrl(REVIEW)).toBe(true);
    expect(isReviewUrl("https://git.example.test/acme/widget/-/merge_requests/7")).toBe(true);
    expect(isReviewUrl("https://git.example.test/acme/widget")).toBe(false);
    expect(normalizeReviewUrl(`${REVIEW}/commits?tab=1#top`)).toBe(REVIEW);
  });

  it("maps a time window to the turns in progress while it was open", () => {
    const turns = [{ ordinal: 0, createdAt: "2026-01-01T00:00:00Z" }, { ordinal: 1, createdAt: "2026-01-01T00:05:00Z" }];
    const at = (time: string) => new Date(`2026-01-01T${time}Z`);
    expect(turnRangeOf(turns, at("00:01:00"), at("00:06:00"))).toEqual({ firstOrdinal: 0, lastOrdinal: 1 });
    // A commit between two turns belongs to the turn before it.
    expect(turnRangeOf(turns, at("00:03:00"), at("00:03:00"))).toEqual({ firstOrdinal: 0, lastOrdinal: 0 });
    expect(turnRangeOf(turns, at("00:05:00"), at("00:05:00"))).toEqual({ firstOrdinal: 1, lastOrdinal: 1 });
    expect(turnRangeOf(turns, new Date("2025-12-31T00:00:00Z"), new Date("2025-12-31T01:00:00Z"))).toBeNull();
    expect(turnRangeOf(turns, null, null)).toBeNull();
  });
});

describe("commit links over HTTP", () => {
  let api: TestApi;
  beforeAll(async () => {
    api = await startTestApi();
    const store = api.app.get<ArchiveStore>(ARCHIVE_STORE);
    await store.resolveSessionIdentity(api.context, { sourceTool: "codex", sourceVersion: "test", nativeSessionId: NATIVE }, FIXTURE_SESSION_ID);
  });
  afterAll(async () => api.close());

  it("announces the capability", async () => {
    const capabilities = await api.request("GET", "/capabilities", { token: null });
    expect(obj(capabilities.body, "ingest")["commitLinks"]).toBe(true);
  });

  it("stores links for known sessions and reports the rest as unresolved", async () => {
    const upload = await api.request("POST", "/ingest/commit-links", {
      body: { links: [link(), link({ nativeSessionId: "not-captured-yet", commitSha: OTHER_SHA, trace: undefined })] },
    });
    expect(upload.status, JSON.stringify(upload.body)).toBe(200);
    expect(upload.body).toEqual({ accepted: 1, unresolved: [1] });
    // Sending it again replaces the row rather than adding one.
    expect((await api.request("POST", "/ingest/commit-links", { body: { links: [link()] } })).body).toEqual({ accepted: 1, unresolved: [] });

    const commits = arr((await api.request("GET", `/sessions/${FIXTURE_SESSION_ID}/commits`)).body);
    expect(commits).toHaveLength(1);
    expect(commits[0]).toMatchObject({
      sessionId: FIXTURE_SESSION_ID, commitSha: SHA, origin: "detected",
      repository: "https://git.example.test/acme/widget", pullRequests: [REVIEW],
      turnRange: { firstOrdinal: 0, lastOrdinal: 1 },
      files: [{ path: "src/widget.ts", ranges: [{ startLine: 3, endLine: 9 }] }],
    });
    expect(obj(commits[0]!, "trace")["x-unknown"]).toEqual({ kept: true });
  });

  it("refuses malformed links and traces for another commit", async () => {
    for (const bad of [
      link({ commitSha: "0123456" }),
      link({ origin: "guessed" }),
      link({ files: [{ path: "a.ts", ranges: [{ startLine: 9, endLine: 3 }] }] }),
      link({ trace: { version: "0.1.0", id: "x", timestamp: "t", files: [], vcs: { type: "git", revision: OTHER_SHA } } }),
      link({ pullRequests: ["javascript:alert(1)"] }),
    ]) {
      expect((await api.request("POST", "/ingest/commit-links", { body: { links: [bad] } })).status).toBe(400);
    }
  });

  it("finds sessions by commit prefix, full id or review URL, and by nothing else", async () => {
    for (const query of [`commit=${SHA.slice(0, 7)}`, `commit=${SHA.toUpperCase()}`, `pr=${encodeURIComponent(REVIEW)}`,
      `commit=${SHA}&repository=${encodeURIComponent("https://git.example.test/acme/widget")}`]) {
      const found = arr((await api.request("GET", `/commit-links?${query}`)).body);
      expect(found, query).toHaveLength(1);
      expect(obj(found[0]!, "session")["id"]).toBe(FIXTURE_SESSION_ID);
    }
    expect(arr((await api.request("GET", `/commit-links?commit=${OTHER_SHA}`)).body)).toEqual([]);
    expect((await api.request("GET", "/commit-links")).status).toBe(400);
    expect((await api.request("GET", "/commit-links?commit=abc")).status).toBe(400);
    expect((await api.request("GET", `/sessions/0191cafe-0000-7000-8000-00000000ffff/commits`)).status).toBe(404);
  });

  it("puts the linked session first when search is given a commit id or review URL", async () => {
    for (const q of [SHA.slice(0, 10), REVIEW]) {
      const items = arr((await api.request("GET", `/search?q=${encodeURIComponent(q)}&mode=lexical`)).body);
      expect(items[0]?.["id"], q).toBe(FIXTURE_SESSION_ID);
    }
  });

  it("keeps links inside the tenant and to the machine that captured the session", async () => {
    const links = api.app.get<ArchiveStore>(ARCHIVE_STORE).commitLinks;
    const stranger = { ...api.context, tenantId: "0191cafe-0000-7000-8000-00000000eeee" };
    expect(await links.find(stranger, { commit: SHA, limit: 10 })).toEqual([]);
    expect(await links.forSession(stranger, FIXTURE_SESSION_ID)).toEqual([]);
    expect(await links.resolve({ ...api.context, machineId: "0191cafe-0000-7000-8000-00000000d002" }, "codex", NATIVE)).toBe(FIXTURE_SESSION_ID);
    expect(await links.resolve({ ...api.context, machineId: "0191cafe-0000-7000-8000-00000000d999" }, "codex", NATIVE)).toBeNull();
  });
});
