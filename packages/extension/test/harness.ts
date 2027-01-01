/** The controller with a fake archive per account and a fake chat service, on the real WebAssembly engine. */
import { type Account, bindingOf } from "../src/archive/sign-in.js";
import { Controller } from "../src/controller.js";
import { MemoryKv, ScopedKv } from "../src/store/kv.js";
import { Outbox } from "../src/store/outbox.js";
import { FakeArchive, urlOf } from "./archive-fake.js";
import { chatgptRoute, FakeService, type Route } from "./fakes.js";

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
