/**
 * What the background does for each service: switch it on or off, run a pass
 * when one is due or when the person is using the service, and upload what
 * the pass queued. Everything the browser provides comes in through
 * `ControllerHost`, so the tests run this with fakes.
 */
import { ArchiveApi, type Fetcher } from "./archive/api.js";
import { Uploader } from "./archive/uploader.js";
import { adoptPeer, type DesktopPeer, sharedCap } from "./desktop-peer.js";
import type { RedactionConfig } from "./mask/redact.js";
import { serviceById, serviceForUrl, SERVICES } from "./services/registry.js";
import type { Service, Transport } from "./services/types.js";
import type { Kv } from "./store/kv.js";
import { Outbox } from "./store/outbox.js";
import { Settings } from "./store/settings.js";
import { StateStore } from "./store/state-store.js";
import { run } from "./sync/engine.js";
import { OutboxSink } from "./sync/outbox-sink.js";
import { DEFAULT_LIMITS, Jitter, type Clock, type Limits } from "./sync/pacing.js";
import { scheduled, utcDay } from "./sync/state.js";
import { serviceStatus, type Status } from "./status.js";

export interface ControllerHost {
  kv: Kv;
  clock: Clock;
  peer: DesktopPeer;
  transport(service: Service): Transport;
  fetcher?: Fetcher;
  limits?: Limits;
  jitter?: Jitter;
}

/** A nudged pass waits this long after the last one, so browsing cannot outpace the schedule much. */
const NUDGE_GAP = 5 * 60_000;

export class Controller {
  readonly settings: Settings;
  readonly states: StateStore;
  readonly outbox: Outbox;
  private readonly running = new Map<string, Promise<void>>();
  private readonly jitter: Jitter;

  constructor(private readonly host: ControllerHost) {
    this.settings = new Settings(host.kv);
    this.states = new StateStore(host.kv);
    this.outbox = new Outbox(host.kv);
    this.jitter = host.jitter ?? Jitter.fromTime();
  }

  /** The desktop app's masks when it answers, else the extension's own. */
  async masks(): Promise<{ masks: RedactionConfig; fromDesktop: boolean }> {
    const desktop = await this.host.peer.redaction();
    return desktop ? { masks: desktop, fromDesktop: true } : { masks: await this.settings.masks(), fromDesktop: false };
  }

  async connect(id: string): Promise<void> {
    const state = await this.states.load(id);
    state.connected = true;
    state.paused = false;
    if (state.health.kind === "needsSignIn") state.health = { kind: "ok" };
    await this.states.save(id, state);
    void this.syncNow(id);
  }

  async disconnect(id: string): Promise<void> {
    await this.states.reset(id);
  }

  async setPaused(id: string, paused: boolean): Promise<void> {
    const state = await this.states.load(id);
    state.paused = paused;
    await this.states.save(id, state);
  }

  /** One pass for one service now, within its allowance, unless one is running. */
  async syncNow(id: string): Promise<void> {
    const service = serviceById(id);
    if (!service) return;
    const running = this.running.get(id);
    if (running) return running;
    const pass = this.pass(service).finally(() => this.running.delete(id));
    this.running.set(id, pass);
    return pass;
  }

  private async pass(service: Service): Promise<void> {
    const account = await this.settings.account();
    if (account === null) return;
    const state = await this.states.load(service.info.id);
    if (!state.connected || state.paused) return;
    const now = this.host.clock.now();
    const peer = await this.host.peer.service(service.info.id);
    adoptPeer(state.known, peer);
    const base = this.host.limits ?? DEFAULT_LIMITS;
    const limits = { ...base, dailyCap: sharedCap(base.dailyCap, peer, utcDay(now)) };
    const { masks } = await this.masks();
    const sink = new OutboxSink(service.info.id, this.outbox, this.states, masks, () => this.host.clock.now());
    await run(service, this.host.transport(service), state, sink, this.host.clock, limits, this.jitter);
    await this.upload();
  }

  /** Runs every connected service whose pass is due, then uploads what waits. */
  async tick(): Promise<void> {
    const now = this.host.clock.now();
    for (const service of SERVICES) {
      if (scheduled(await this.states.load(service.info.id), now)) await this.syncNow(service.info.id);
    }
    await this.upload();
  }

  /** The person opened or moved within a service's page: read it soon, not only on the schedule. */
  async nudge(url: string): Promise<void> {
    const found = serviceForUrl(url);
    if (!found) return;
    const id = found.service.info.id;
    const state = await this.states.load(id);
    if (!state.connected || state.paused) return;
    const now = this.host.clock.now();
    if (state.health.kind === "needsSignIn") {
      // Back on the site, possibly signed in again: check once more.
      state.health = { kind: "ok" };
      await this.states.save(id, state);
      await this.syncNow(id);
      return;
    }
    if (found.conversation === null) return;
    if (state.lastSyncAt !== null && now - state.lastSyncAt < NUDGE_GAP) return;
    if (state.health.kind === "throttled" && now < state.health.until) return;
    await this.syncNow(id);
  }

  async upload(): Promise<void> {
    const account = await this.settings.account();
    if (account === null) return;
    const api = new ArchiveApi(account.endpoint, this.host.fetcher);
    await new Uploader(api, account.apiKey, account.machineId, this.outbox, () => this.host.clock.now()).drain();
  }

  async status(): Promise<Status> {
    const [account, signIn, masks, counts] = await Promise.all([
      this.settings.account(), this.settings.signIn(), this.masks(), this.outbox.counts(),
    ]);
    const services = await Promise.all(SERVICES.map(async (service) =>
      serviceStatus(service, await this.states.load(service.info.id), counts, this.host.clock.now())));
    return {
      account: account && { endpoint: account.endpoint, email: account.email, machineName: account.machineName },
      signIn,
      masks: masks.masks,
      masksFromDesktop: masks.fromDesktop,
      services,
    };
  }
}
