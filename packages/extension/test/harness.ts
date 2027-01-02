/** The controller with a fake archive per account and a fake chat service, on the real WebAssembly engine. */
import { expect } from "vitest";
import { type Account, bindingOf } from "../src/archive/sign-in.js";
import { Controller } from "../src/controller.js";
import { MemoryKv, ScopedKv } from "../src/store/kv.js";
import { Outbox } from "../src/store/outbox.js";
import { FakeArchive, urlOf } from "./archive-fake.js";
import { chatgptRoute, FakeService, ok, type Route } from "./fakes.js";

export const accountA: Account = { endpoint: "https://a.example.test/v1", apiKey: "memoar_a", apiKeyId: "ka", machineId: "machine-a", machineName: "n", email: null, owner: "user-a" };
export const accountB: Account = { endpoint: "https://b.example.test/v1", apiKey: "memoar_b", apiKeyId: "kb", machineId: "machine-b", machineName: "n", email: null, owner: "user-b" };
export const DAY = 86_400_000;

export function setup(route: Route = chatgptRoute(3)) {
  const kv = new MemoryKv();
  const archives = new Map([[accountA.endpoint, new FakeArchive()], [accountB.endpoint, new FakeArchive()]]);
  const service = new FakeService(route);
  let now = Date.UTC(2027, 0, 1, 12);
  const controller = new Controller({
    kv,
    now: () => now,
    sleep: () => Promise.resolve(),
    seed: () => 7,
    transport: () => service,
    fetcher: (input, init) => archives.get(`${new URL(urlOf(input)).origin}/v1`)!.fetch(input, init),
  });
  return { kv, archives, service, controller, advance: (ms: number) => { now += ms; }, now: () => now };
}

export const archiveOf = (archives: Map<string, FakeArchive>, account: Account) => archives.get(account.endpoint)!;
export const outboxOf = (kv: MemoryKv, account: Account) => new Outbox(new ScopedKv(kv, bindingOf(account)));

/** One made-up Claude organization with one chat. */
export const claudeRoute: Route = (request) => {
  const url = new URL(request.url);
  if (url.pathname === "/api/organizations") return ok([{ uuid: "org-1", capabilities: ["chat"] }]);
  if (url.pathname.endsWith("/chat_conversations")) return ok([{ uuid: "u1", updated_at: "2026-12-30T10:00:00Z", created_at: "2026-12-01T10:00:00Z" }]);
  if (url.pathname.includes("/chat_conversations/")) return ok({ uuid: "u1", chat_messages: [] });
  return undefined;
};

/** ChatGPT with one chat and Claude with one chat. */
export const both: Route = (request) => (new URL(request.url).host === "claude.ai" ? claudeRoute(request) : chatgptRoute(1)(request));

export const SERVICES = [
  { id: "chatgpt", source: "chatgpt-web" },
  { id: "claude", source: "claude-web" },
] as const;

/** One conversation of `id` queued while the archive refuses uploads. */
export async function queuedOne(id: string) {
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
