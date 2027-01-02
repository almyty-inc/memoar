import { describe, expect, it } from "vitest";
import { ArchiveApi, ArchiveError } from "../src/archive/api.js";
import { endpointPattern, EndpointError, HOSTED_ENDPOINT, isHosted, normalizeEndpoint } from "../src/archive/endpoint.js";
import { conversationPath, encodeSourcePath, filePath, sha256Hex, storedFileName, uuidV7 } from "../src/archive/paths.js";
import { bindingOf, EXTENSION_SCOPES, signIn, SignInError, signOut, type SignInHost } from "../src/archive/sign-in.js";
import { OPEN, Uploader } from "../src/archive/uploader.js";
import { MemoryKv } from "../src/store/kv.js";
import { Outbox, toBase64 } from "../src/store/outbox.js";
import { FakeArchive, type Handler, urlOf } from "./archive-fake.js";

const HOST = "https://memoar.example.test/v1";
const NONE = { secrets: false, emailAddresses: false, homePaths: false };

describe("the archive address", () => {
  it("defaults to the hosted archive and adds /v1 to a bare host", () => {
    expect(normalizeEndpoint("  ")).toBe(HOSTED_ENDPOINT);
    expect(normalizeEndpoint("https://memoar.example.test/")).toBe(HOST);
    expect(normalizeEndpoint("https://memoar.example.test/api/v1//")).toBe("https://memoar.example.test/api/v1");
    expect(normalizeEndpoint("http://localhost:4000")).toBe("http://localhost:4000/v1");
    expect(isHosted(normalizeEndpoint(""))).toBe(true);
    expect(endpointPattern("https://memoar.example.test:8443/v1")).toBe("https://memoar.example.test/*");
  });

  it("refuses plain http off this computer, and anything that is not a URL", () => {
    expect(() => normalizeEndpoint("http://memoar.example.test")).toThrow(EndpointError);
    expect(() => normalizeEndpoint("memoar.example.test")).toThrow(/not a URL/u);
    expect(() => normalizeEndpoint("https://u:p@memoar.example.test")).toThrow(EndpointError);
  });
});

function host(archive: FakeArchive, opened: string[] = []): SignInHost & { codes: string[] } {
  let now = 0;
  const codes: string[] = [];
  return {
    fetcher: archive.fetch,
    openTab: (url) => { opened.push(url); return Promise.resolve(); },
    sleep: (ms) => { now += ms; return Promise.resolve(); },
    now: () => now,
    progress: (code) => { codes.push(code); return Promise.resolve(); },
    codes,
  };
}

function deviceFlow(polls: { status: number; body?: unknown }[]): Handler {
  let poll = 0;
  return (call) => {
    if (call.path === "/auth/device") return { status: 201, body: { deviceCode: "dc", userCode: "BCDF-GHJK", verificationUri: "https://app.test/device", verificationUriComplete: "https://app.test/device?code=BCDF-GHJK", expiresIn: 600, interval: 5 } };
    if (call.path === "/auth/device/token") return polls[Math.min(poll++, polls.length - 1)];
    if (call.path === "/machines") return { status: 201, body: { id: "machine-1" } };
    if (call.path === "/auth/api-keys") return { status: 201, body: { secret: "memoar_key", apiKey: { id: "key-1" } } };
    if (call.path === "/auth/me") return { status: 200, body: { id: "user-1", email: "person@example.test" } };
    return undefined;
  };
}

describe("signing in through the browser", () => {
  it("opens the approval page, waits out pending and slow-down answers, and keeps only a capture key", async () => {
    const archive = new FakeArchive(deviceFlow([{ status: 428 }, { status: 429 }, { status: 200, body: { accessToken: "session" } }]));
    const opened: string[] = [];
    const flow = host(archive, opened);
    const account = await signIn(HOST, "memoar extension · Firefox on Linux", "ext-0123456789abcdef", "0.6.0", flow);
    expect(opened).toEqual(["https://app.test/device?code=BCDF-GHJK"]);
    expect(flow.codes).toEqual(["BCDF-GHJK"]);
    expect(flow.now()).toBe(5000 + 5000 + 10000);
    expect(account).toEqual({ endpoint: HOST, apiKey: "memoar_key", apiKeyId: "key-1", machineId: "machine-1", machineName: "memoar extension · Firefox on Linux", email: "person@example.test", owner: "user-1" });
    const machine = archive.calls.find((call) => call.path === "/machines");
    expect(machine?.headers.authorization).toBe("Bearer session");
    expect(machine?.body).toMatchObject({ platform: "browser-extension", installationId: "ext-0123456789abcdef", agentVersion: "0.6.0" });
    expect(archive.calls.find((call) => call.path === "/auth/api-keys")?.body).toEqual({ name: "memoar agent · memoar extension · Firefox on Linux", scopes: [...EXTENSION_SCOPES] });
  });

  it("reports a denial, an expiry, and an archive without browser sign-in", async () => {
    await expect(signIn(HOST, "n", "ext-0123456789abcdef", "0", host(new FakeArchive(deviceFlow([{ status: 403 }]))))).rejects.toThrow("denied");
    await expect(signIn(HOST, "n", "ext-0123456789abcdef", "0", host(new FakeArchive(deviceFlow([{ status: 410 }]))))).rejects.toThrow("expired");
    await expect(signIn(HOST, "n", "ext-0123456789abcdef", "0", host(new FakeArchive(deviceFlow([{ status: 428 }]))))).rejects.toThrow("expired");
    await expect(signIn(HOST, "n", "ext-0123456789abcdef", "0", host(new FakeArchive(deviceFlow([{ status: 400, body: { code: "invalid_grant", detail: "bad code" } }]))))).rejects.toThrow("bad code");
    await expect(signIn(HOST, "n", "i", "0", host(new FakeArchive(() => ({ status: 404 }))))).rejects.toThrow(SignInError);
    await expect(signIn(HOST, "n", "i", "0", host(new FakeArchive((call) => (call.path === "/auth/device" ? { status: 201, body: {} } : undefined))))).rejects.toThrow("deviceCode");
  });

  it("tolerates a few polls that do not reach the archive", async () => {
    let failures = 0;
    const archive = new FakeArchive(deviceFlow([{ status: 200, body: { accessToken: "s" } }]));
    const flaky: SignInHost = { ...host(archive), fetcher: (input, init) => (urlOf(input).endsWith("/device/token") && failures++ < 3 ? Promise.reject(new TypeError("offline")) : archive.fetch(input, init)) };
    expect((await signIn(HOST, "n", "ext-0123456789abcdef", "0", flaky)).machineId).toBe("machine-1");
    const dead: SignInHost = { ...host(archive), fetcher: (input, init) => (urlOf(input).endsWith("/device/token") ? Promise.reject(new TypeError("offline")) : archive.fetch(input, init)) };
    await expect(signIn(HOST, "n", "ext-0123456789abcdef", "0", dead)).rejects.toThrow("could not be reached");
  });

  it("revokes its own key on sign-out, and accepts one already gone", async () => {
    const archive = new FakeArchive((call) => (call.method === "DELETE" ? { status: 204 } : undefined));
    const account = { endpoint: HOST, apiKey: "memoar_key", apiKeyId: "key-1", machineId: "m", machineName: "n", email: null, owner: "o" };
    await signOut(account, archive.fetch);
    expect(archive.calls[0]).toMatchObject({ method: "DELETE", path: "/auth/api-keys/key-1", headers: { "x-memoar-key": "memoar_key" } });
    await signOut(account, new FakeArchive(() => ({ status: 404 })).fetch);
    await signOut({ ...account, apiKeyId: null });
    await expect(signOut(account, new FakeArchive(() => ({ status: 500 })).fetch)).rejects.toThrow(ArchiveError);
  });
});

async function queued(outbox: Outbox, path: string, text: string, sha: string) {
  await outbox.put({ source: "chatgpt-web", sourcePath: path, sha256: sha, size: text.length, modifiedAt: "2027-01-01T00:00:00.000Z", body: toBase64(new TextEncoder().encode(text)), masks: NONE, maskable: true });
}

describe("uploading", () => {
  const sha = (n: number) => n.toString(16).padStart(64, "0");

  it("sends only what the archive lacks, declares the whole batch and empties the outbox", async () => {
    const archive = new FakeArchive();
    archive.stored.set(sha(2), { source: "chatgpt-web", sourcePath: "x", bytes: new Uint8Array() });
    const outbox = new Outbox(new MemoryKv());
    await queued(outbox, "p/1.json", "one", sha(1));
    await queued(outbox, "p/2.json", "two", sha(2));
    const report = await new Uploader(new ArchiveApi(HOST, archive.fetch), "memoar_key", "machine-1", outbox, NONE).drain();
    expect(report).toEqual({ uploaded: 1, duplicates: 1, failed: 0, stopped: null });
    const put = archive.calls.find((call) => call.method === "PUT");
    expect(put?.headers).toMatchObject({ "x-memoar-source": "chatgpt-web", "x-memoar-source-path": "p%2F1.json", authorization: "Bearer mt-1" });
    expect(archive.calls.find((call) => call.path === "/ingest/manifests")?.body).toMatchObject({ machineId: "machine-1", artifacts: [{ sha256: sha(1) }, { sha256: sha(2) }] });
    expect(await outbox.all()).toEqual([]);
  });

  it("renews a refused machine token once, and sets aside a body the archive will never take", async () => {
    let refused = true;
    const archive = new FakeArchive((call) => {
      if (call.method === "PUT" && call.path.endsWith(sha(1)) && refused) { refused = false; return { status: 401 }; }
      if (call.method === "PUT" && call.path.endsWith(sha(2))) return { status: 413, body: { detail: "too large" } };
      return undefined;
    });
    const outbox = new Outbox(new MemoryKv());
    await queued(outbox, "p/1.json", "one", sha(1));
    await queued(outbox, "p/2.json", "two", sha(2));
    const report = await new Uploader(new ArchiveApi(HOST, archive.fetch), "k", "m", outbox, NONE).drain();
    expect(report).toMatchObject({ uploaded: 1, failed: 1, stopped: null });
    const [left] = await outbox.all();
    expect(left).toMatchObject({ sha256: sha(2), refused: "too large", attempts: 1 });
    expect((await outbox.counts()).get("chatgpt-web")).toEqual({ waiting: 0, refused: 1 });
  });

  it("stops on an outage, keeps the entry for later, and checks the receipt", async () => {
    const outbox = new Outbox(new MemoryKv());
    await queued(outbox, "p/1.json", "one", sha(1));
    const down = new FakeArchive((call) => (call.method === "PUT" ? { status: 503 } : undefined));
    let now = 1000;
    const report = await new Uploader(new ArchiveApi(HOST, down.fetch), "k", "m", outbox, NONE, OPEN, () => now).drain();
    expect(report.stopped).toMatch(/503/u);
    expect(await outbox.due(now, 10, 1e9)).toEqual([]);
    now += 61_000;
    expect(await outbox.due(now, 10, 1e9)).toHaveLength(1);
    const liar = new FakeArchive((call) => (call.path === "/ingest/manifests" ? { status: 202, body: { batchId: "other", accepted: 1, duplicate: 0 } } : undefined));
    expect((await new Uploader(new ArchiveApi(HOST, liar.fetch), "k", "m", outbox, NONE, OPEN, () => now).drain()).stopped).toMatch(/receipt/u);
    const locked = new FakeArchive();
    locked.rejectToken = true;
    now += 10 * 60_000;
    expect((await new Uploader(new ArchiveApi(HOST, locked.fetch), "k", "m", outbox, NONE, OPEN, () => now).drain()).stopped).toBeTruthy();
  });

  it("reads capabilities, defaulting to the plain shape", async () => {
    expect(await new ArchiveApi(HOST, new FakeArchive().fetch).capabilities()).toEqual({ attachments: true, maxArtifactBytes: 1000 });
    expect(await new ArchiveApi(HOST, new FakeArchive(() => ({ status: 500 })).fetch).capabilities()).toEqual({ attachments: false, maxArtifactBytes: null });
    await expect(new ArchiveApi(HOST, new FakeArchive((call) => (call.path === "/auth/machine-token" ? { status: 201, body: {} } : undefined)).fetch).machineToken("k", "m")).rejects.toThrow(ArchiveError);
  });
});

describe("the queue under stricter masks", () => {
  const sha = (n: number) => n.toString(16).padStart(64, "0");

  it("drops what cannot be masked again, keeps what masks do not reach, and stops once signed out", async () => {
    const outbox = new Outbox(new MemoryKv());
    const raw = new Uint8Array([0xff, ...new TextEncoder().encode(" eve@example.test")]);
    await outbox.put({ source: "claude-web-file", sourcePath: "p/files/t", sha256: sha(1), size: raw.length, modifiedAt: "t", body: toBase64(raw), masks: NONE, maskable: true });
    await outbox.put({ source: "claude-web-file", sourcePath: "p/files/b", sha256: sha(2), size: raw.length, modifiedAt: "t", body: toBase64(raw), masks: NONE, maskable: false });
    const archive = new FakeArchive();
    const stricter = { ...NONE, emailAddresses: true };
    const report = await new Uploader(new ArchiveApi(HOST, archive.fetch), "k", "m", outbox, stricter).drain();
    expect(report.uploaded).toBe(1);
    expect([...archive.stored.values()].map((upload) => upload.sourcePath)).toEqual(["p/files/b"]);
    expect(await outbox.all()).toEqual([]);
    await queued(outbox, "p/3.json", "three", sha(3));
    const stopped = await new Uploader(new ArchiveApi(HOST, archive.fetch), "k", "m", outbox, NONE, { alive: () => false, allows: () => true }).drain();
    expect(stopped.stopped).toBe("signed out");
    expect(await outbox.all()).toHaveLength(1);
  });
});

describe("accounts and paths", () => {
  it("bind an account to its archive and owner, the machine standing in when the archive names no user", async () => {
    expect(bindingOf({ endpoint: HOST, owner: "u" })).toBe(`${HOST}#u`);
    const archive = new FakeArchive((call) => (call.path === "/auth/me" ? { status: 500 } : deviceFlow([{ status: 200, body: { accessToken: "s" } }])(call)));
    expect((await signIn(HOST, "n", "ext-0123456789abcdef", "0", host(archive))).owner).toBe("machine-1");
  });

  it("name conversations and files like the desktop app, under the extension's root", async () => {
    expect(storedFileName("../etc/passwd")).toBe("___etc_passwd");
    expect(conversationPath("chatgpt", "6751a2b0-0c1d")).toBe("memoar-extension/account-sync/chatgpt/conversations/6751a2b0-0c1d.json");
    expect(filePath("claude", "file-a/b")).toBe("memoar-extension/account-sync/claude/files/file-a_b");
    expect(encodeSourcePath("/Users/ünï 日本/x.jsonl")).toBe("%2FUsers%2F%C3%BCn%C3%AF%20%E6%97%A5%E6%9C%AC%2Fx.jsonl");
    expect(await sha256Hex(new TextEncoder().encode("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(uuidV7(Date.UTC(2027, 0, 1))).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
  });
});
