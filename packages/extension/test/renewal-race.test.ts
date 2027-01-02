/**
 * A service paused or switched off while an upload waits on the archive
 * sends nothing more: not the PUT after a token renewal, not the manifest
 * after a token fetch, not the delta query. What it held back stays queued
 * with no retry penalty and goes up once the service is on again. Synthetic
 * accounts and chats only.
 */
import { describe, expect, it } from "vitest";
import type { Controller } from "../src/controller.js";
import type { Call } from "./archive-fake.js";
import { accountA, outboxOf, queuedOne, SERVICES } from "./harness.js";

const ACTIONS = [
  {
    action: "pause",
    hold: (controller: Controller, id: string) => controller.setPaused(id, true),
    release: (controller: Controller, id: string) => controller.setPaused(id, false),
  },
  {
    action: "disconnect",
    hold: (controller: Controller, id: string) => controller.disconnect(id),
    release: async (controller: Controller, id: string) => {
      await controller.connect(id);
      await controller.syncNow(id);
    },
  },
] as const;

const UNAUTHORIZED = { status: 401, body: { code: "unauthorized" } };
const isToken = (call: Call) => call.path === "/auth/machine-token";

type Harness = Awaited<ReturnType<typeof queuedOne>>;

/** Checks the queue is untouched and nothing reached the manifest, then uploads it once the service is on again. */
async function heldThenReleased(harness: Harness, id: string, source: string, release: (controller: Controller, id: string) => Promise<void>) {
  const { archive, controller, kv } = harness;
  expect(archive.calls.some((call) => call.path === "/ingest/manifests")).toBe(false);
  const waiting = await outboxOf(kv, accountA).all();
  expect(waiting).toHaveLength(1);
  expect(waiting[0]).toMatchObject({ source, attempts: 0 });
  archive.intercept = null;
  archive.tokenExpiresAt = "2099-01-01T00:00:00Z";
  await release(controller, id);
  await controller.upload();
  expect([...archive.stored.values()].map((upload) => upload.source)).toContain(source);
  expect(await outboxOf(kv, accountA).all()).toHaveLength(0);
}

describe.each(SERVICES)("$id held back while a request is open", ({ id, source }) => {
  it.each(ACTIONS)("sends no PUT after a $action during the token renewal", async ({ hold, release }) => {
    const harness = await queuedOne(id);
    let first = true;
    harness.archive.intercept = async (call) => {
      if (call.method !== "PUT" || !first) return undefined;
      first = false;
      await hold(harness.controller, id);
      return UNAUTHORIZED;
    };
    await harness.controller.upload();
    expect(harness.archive.stored.size).toBe(0);
    expect(harness.archive.calls.filter((call) => call.method === "PUT")).toHaveLength(1);
    await heldThenReleased(harness, id, source, release);
  });
});

describe.each(ACTIONS)("a $action while a request is open", ({ hold, release }) => {
  it("puts no retry penalty on an entry whose PUT fails after it was held back", async () => {
    const harness = await queuedOne("chatgpt");
    harness.archive.intercept = async (call) => {
      if (call.method !== "PUT") return undefined;
      harness.archive.intercept = null;
      await hold(harness.controller, "chatgpt");
      return { status: 503 };
    };
    await harness.controller.upload();
    expect(harness.archive.stored.size).toBe(0);
    await heldThenReleased(harness, "chatgpt", "chatgpt-web", release);
  });

  it("sends no delta query when it comes during the first token fetch", async () => {
    const harness = await queuedOne("chatgpt");
    let first = true;
    harness.archive.intercept = async (call) => {
      if (!isToken(call) || !first) return undefined;
      first = false;
      await hold(harness.controller, "chatgpt");
      return undefined;
    };
    await harness.controller.upload();
    expect(harness.archive.calls.filter((call) => call.path.startsWith("/ingest"))).toHaveLength(0);
    await heldThenReleased(harness, "chatgpt", "chatgpt-web", release);
  });

  it("sends no manifest when it comes during the token fetch before the manifest", async () => {
    const harness = await queuedOne("chatgpt");
    harness.archive.tokenExpiresAt = "2027-01-01T12:05:00Z";
    let tokens = 0;
    harness.archive.intercept = async (call) => {
      if (call.method === "PUT") harness.advance(10 * 60_000);
      if (!isToken(call)) return undefined;
      tokens += 1;
      if (tokens === 2) await hold(harness.controller, "chatgpt");
      return undefined;
    };
    await harness.controller.upload();
    expect(tokens).toBe(2);
    expect(harness.archive.stored.size).toBe(1);
    await heldThenReleased(harness, "chatgpt", "chatgpt-web", release);
  });
});
