/**
 * What the background does for each service: switch it on or off, run a
 * pass of the shared engine when one is due or when the person is using the
 * service, and upload what the pass queued.
 *
 * Everything per account (sync state, which services are on, the upload
 * queue) is kept under the binding of the archive and the account on it. A
 * pass or an upload belongs to the binding it started under and stops as soon
 * as the person signs out or signs in to another account, so nothing one
 * account queued ever reaches another archive or account.
 */
import { ArchiveApi, type Fetcher } from "./archive/api.js";
import { type Account, bindingOf } from "./archive/sign-in.js";
import { type UploadGate, Uploader } from "./archive/uploader.js";
import { type Masks, scheduled, uploadsAllowed } from "./core.js";
import { browserServices, type BrowserService, serviceById, serviceForUrl } from "./services.js";
import { type Kv, ScopedKv } from "./store/kv.js";
import { Outbox } from "./store/outbox.js";
import { Settings } from "./store/settings.js";
import { StateStore, viewOf } from "./store/state-store.js";
import { OutboxSink } from "./sync/outbox-sink.js";
import { runPass } from "./sync/pass-runner.js";
import type { PageAnswer } from "./transport/page-request.js";
import type { FetchRequest } from "./transport/tab-transport.js";

export interface ControllerHost {
  kv: Kv;
  now(): number;
  sleep(ms: number): Promise<void>;
  transport(service: BrowserService): { send(request: FetchRequest): Promise<PageAnswer> };
  fetcher?: Fetcher;
  /** Engine limits, for tests. */
  limits?: object;
  seed?(): number;
}

/** One account's stores, and whether it is still the signed-in one. */
export interface Session {
  account: Account;
  binding: string;
  states: StateStore;
  outbox: Outbox;
  alive: () => boolean;
}

/** A nudged pass waits this long after the last one, so browsing cannot outpace the schedule much. */
const NUDGE_GAP = 5 * 60_000;

export class Controller {
  readonly settings: Settings;
  private readonly running = new Map<string, Promise<void>>();
  /** The binding of the signed-in account, as last read. */
  private current: string | null = null;
  /** Services paused or switched off per account, so running work sees it before the next read. */
  private readonly held = new Map<string, Set<string>>();

  constructor(private readonly host: ControllerHost) {
    this.settings = new Settings(host.kv);
  }

  /** The signed-in account's stores, or null when nobody is signed in. */
  async session(): Promise<Session | null> {
    const account = await this.settings.account();
    this.current = account === null ? null : bindingOf(account);
    if (account === null) return null;
    const binding = bindingOf(account);
    const scoped = new ScopedKv(this.host.kv, binding);
    return { account, binding, states: new StateStore(scoped), outbox: new Outbox(scoped), alive: () => this.current === binding };
  }

  /** Signs in or out: whatever runs for the previous account stops at its next step. */
  async setAccount(account: Account | null): Promise<void> {
    await this.settings.setAccount(account);
    this.current = account === null ? null : bindingOf(account);
    this.running.clear();
  }

  /** Holds a service back at once, for passes and uploads already running, or lets it go. */
  private hold(binding: string, id: string, held: boolean): void {
    const ids = this.held.get(binding) ?? new Set<string>();
    if (held) ids.add(id);
    else ids.delete(id);
    this.held.set(binding, ids);
  }

  private isHeld(binding: string, id: string): boolean {
    return this.held.get(binding)?.has(id) === true;
  }

  async connect(id: string): Promise<void> {
    const session = await this.session();
    if (!session || !serviceById(id)) return;
    await session.states.update(id, { connected: true, paused: false, clearSignIn: true });
    this.hold(session.binding, id, false);
    void this.syncNow(id);
  }

  /** Forgets the progress. What waits for upload stays, held back until the service is on again. */
  async disconnect(id: string): Promise<void> {
    const session = await this.session();
    if (!session) return;
    this.hold(session.binding, id, true);
    await session.states.reset(id);
  }

  async setPaused(id: string, paused: boolean): Promise<void> {
    const session = await this.session();
    if (!session) return;
    if (paused) this.hold(session.binding, id, true);
    await session.states.update(id, { paused });
    if (!paused) this.hold(session.binding, id, false);
  }

  /** One pass for one service now, within its allowance, unless one is running. */
  async syncNow(id: string): Promise<void> {
    const service = serviceById(id);
    const session = await this.session();
    if (!service || !session) return;
    const key = `${session.binding}\n${id}`;
    const running = this.running.get(key);
    if (running) return running;
    const pass = this.pass(service, session).finally(() => this.running.delete(key));
    this.running.set(key, pass);
    return pass;
  }

  private async pass(service: BrowserService, session: Session): Promise<void> {
    const state = await session.states.load(service.id);
    const view = viewOf(state);
    if (!view.connected || view.paused) return;
    const sink = new OutboxSink(service, session.outbox, await this.settings.masks(), () => this.host.now());
    await runPass(service.id, state, {
      transport: this.host.transport(service),
      sink,
      saveState: (next) => session.states.save(service.id, next),
      now: () => this.host.now(),
      sleep: (ms) => this.host.sleep(ms),
      alive: () => session.alive() && !this.isHeld(session.binding, service.id),
    }, this.host.seed?.() ?? Math.floor(Math.random() * 2 ** 32), this.host.limits);
    await this.upload(session);
  }

  /** Runs every switched-on service whose pass is due, then uploads what waits. */
  async tick(): Promise<void> {
    const session = await this.session();
    if (!session) return;
    for (const service of browserServices()) {
      const state = await session.states.load(service.id);
      if (state !== "" && scheduled(state, this.host.now())) await this.syncNow(service.id);
    }
    await this.upload(session);
  }

  /** The person opened or moved within a service's page: read it soon, not only on the schedule. */
  async nudge(url: string): Promise<void> {
    const found = serviceForUrl(url);
    const session = await this.session();
    if (!found || !session) return;
    const id = found.service.id;
    const view = viewOf(await session.states.load(id));
    if (!view.connected || view.paused) return;
    if (view.health.kind === "needsSignIn") {
      // Back on the site, possibly signed in again: check once more.
      await session.states.update(id, { clearSignIn: true });
      await this.syncNow(id);
      return;
    }
    if (found.conversation === null) return;
    if (view.lastSyncAt !== null && this.host.now() - Date.parse(view.lastSyncAt) < NUDGE_GAP) return;
    if (view.health.kind === "throttled" && this.host.now() < Date.parse(view.health.until)) return;
    await this.syncNow(id);
  }

  /** Uploads the signed-in account's queue to its own archive, and only that. */
  async upload(session?: Session | null): Promise<void> {
    const active = session ?? (await this.session());
    if (!active || !active.alive()) return;
    const api = new ArchiveApi(active.account.endpoint, this.host.fetcher);
    const masks: Masks = await this.settings.masks();
    // Only services switched on and not paused upload. Another service's queue
    // stays as it is, and goes up once the person turns that service on again.
    const owners = new Map<string, string>();
    for (const service of browserServices()) {
      if (!uploadsAllowed(await active.states.load(service.id))) continue;
      owners.set(service.source, service.id);
      owners.set(service.fileSource, service.id);
    }
    const gate: UploadGate = {
      alive: active.alive,
      allows: (source) => {
        const id = owners.get(source);
        return id !== undefined && !this.isHeld(active.binding, id);
      },
    };
    await new Uploader(api, active.account.apiKey, active.account.machineId, active.outbox, masks, gate, () => this.host.now()).drain();
  }
}
