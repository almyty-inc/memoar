/**
 * A paused or switched-off service uploads nothing: not from a pass already
 * running, not in a manifest, not from its outbox. Its queue stays as it is
 * and goes up once the person turns the service on again. Other services are
 * not held back. Synthetic accounts and chats only.
 */
import { describe, expect, it } from "vitest";
import { chatgptRoute, ok, type Route } from "./fakes.js";
import { accountA, archiveOf, outboxOf, setup } from "./harness.js";

const HOUR = 3_600_000;

/** One made-up Claude organization with one chat. */
const claudeRoute: Route = (request) => {
  const url = new URL(request.url);
  if (url.pathname === "/api/organizations") return ok([{ uuid: "org-1", capabilities: ["chat"] }]);
  if (url.pathname.endsWith("/chat_conversations")) return ok([{ uuid: "u1", updated_at: "2026-12-30T10:00:00Z", created_at: "2026-12-01T10:00:00Z" }]);
  if (url.pathname.includes("/chat_conversations/")) return ok({ uuid: "u1", chat_messages: [] });
  return undefined;
};

const both: Route = (request) => (new URL(request.url).host === "claude.ai" ? claudeRoute(request) : chatgptRoute(1)(request));

const SERVICES = [
  { id: "chatgpt", source: "chatgpt-web" },
  { id: "claude", source: "claude-web" },
] as const;

/** One conversation of `id` queued while the archive refuses uploads. */
async function queuedOne(id: string) {
  const harness = setup(both);
  const archive = archiveOf(harness.archives, accountA);
  archive.rejectToken = true;
  await harness.controller.setAccount(accountA);
  await harness.controller.connect(id);
  await harness.controller.syncNow(id);
  expect(await outboxOf(harness.kv, accountA).all()).toHaveLength(1);
  archive.rejectToken = false;
  return { ...harness, archive };
}

describe.each(SERVICES)("$id while held back", ({ id, source }) => {
  it("uploads nothing while paused, keeps the queue, and uploads it after resuming", async () => {
    const { controller, archive, kv, advance } = await queuedOne(id);
    await controller.setPaused(id, true);
    advance(HOUR);
    await controller.tick();
    await controller.upload();
    expect(archive.stored.size).toBe(0);
    expect(archive.calls.filter((call) => call.path.startsWith("/ingest"))).toHaveLength(0);
    const [waiting] = await outboxOf(kv, accountA).all();
    expect(waiting).toMatchObject({ source, attempts: 0 });
    await controller.setPaused(id, false);
    await controller.upload();
    expect([...archive.stored.values()].map((upload) => upload.source)).toEqual([source]);
    expect(await outboxOf(kv, accountA).all()).toHaveLength(0);
  });

  it("uploads nothing once switched off, keeps the queue, and uploads it after switching on again", async () => {
    const { controller, archive, kv, advance } = await queuedOne(id);
    const before = JSON.stringify(await outboxOf(kv, accountA).all());
    await controller.disconnect(id);
    advance(HOUR);
    await controller.tick();
    await controller.upload();
    expect(archive.stored.size).toBe(0);
    expect(JSON.stringify(await outboxOf(kv, accountA).all())).toBe(before);
    await controller.connect(id);
    await controller.syncNow(id);
    await controller.upload();
    expect([...archive.stored.values()].map((upload) => upload.source)).toContain(source);
    expect(await outboxOf(kv, accountA).all()).toHaveLength(0);
  });
});

describe("holding one service back", () => {
  it("does not hold back the others", async () => {
    const { controller, archive, kv } = await queuedOne("chatgpt");
    archive.rejectToken = true;
    await controller.connect("claude");
    await controller.syncNow("claude");
    archive.rejectToken = false;
    await controller.setPaused("chatgpt", true);
    await controller.upload();
    expect([...archive.stored.values()].map((upload) => upload.source)).toEqual(["claude-web"]);
    expect((await outboxOf(kv, accountA).all()).map((entry) => entry.source)).toEqual(["chatgpt-web"]);
  });

  it("stops a pass that is running when the service is paused, and uploads nothing it queued", async () => {
    const harness = setup(chatgptRoute(5));
    const archive = archiveOf(harness.archives, accountA);
    await harness.controller.setAccount(accountA);
    await harness.controller.connect("chatgpt");
    harness.service.onSend = (request) => {
      if (request.url.endsWith("/conversation/c1")) void harness.controller.setPaused("chatgpt", true);
    };
    await harness.controller.syncNow("chatgpt");
    const paused = harness.service.sent.findIndex((request) => request.url.endsWith("/conversation/c1"));
    expect(harness.service.sent).toHaveLength(paused + 1);
    expect(archive.calls.filter((call) => call.path.startsWith("/ingest"))).toHaveLength(0);
    const queued = await outboxOf(harness.kv, accountA).all();
    expect(queued.length).toBeGreaterThan(0);
    harness.service.onSend = () => undefined;
    await harness.controller.setPaused("chatgpt", false);
    await harness.controller.upload();
    expect(archive.stored.size).toBe(queued.length);
  });
});
