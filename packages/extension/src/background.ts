/**
 * The background: a service worker in Chromium browsers, an event page in
 * Firefox. It only wires browser events to the controller and the popup's
 * requests to `handle`.
 */
import { Controller } from "./controller.js";
import { NativeDesktopPeer, NATIVE_HOST } from "./desktop-peer.js";
import { handle, type BackgroundHost } from "./messages.js";
import { ext, family } from "./platform.js";
import { ExtensionKv } from "./store/kv.js";
import { systemClock } from "./sync/pacing.js";
import { SessionTransport, tabRunner } from "./transport/tab-transport.js";

const api = ext();
const browserFamily = family(api.runtime.getURL(""));

const OS_NAMES: Record<string, string> = { mac: "macOS", win: "Windows", linux: "Linux", cros: "ChromeOS", android: "Android", openbsd: "OpenBSD" };

async function machineName(): Promise<string> {
  const info = await api.runtime.getPlatformInfo();
  const browser = browserFamily === "firefox" ? "Firefox" : "Chromium browser";
  return `memoar extension · ${browser} on ${OS_NAMES[info.os] ?? info.os}`;
}

const controller = new Controller({
  kv: new ExtensionKv(api.storage.local),
  clock: systemClock,
  peer: new NativeDesktopPeer(async (message) => {
    // Without the optional permission the API is absent: no peer.
    if (typeof api.runtime.sendNativeMessage !== "function") return null;
    return api.runtime.sendNativeMessage(NATIVE_HOST, message) as Promise<unknown>;
  }),
  transport: (service) => new SessionTransport(service.info.origin, tabRunner(service.info.origin, api)),
});

async function host(): Promise<BackgroundHost> {
  return {
    version: api.runtime.getManifest().version,
    machineName: await machineName(),
    signIn: {
      openTab: async (url) => { await api.tabs.create({ url }); },
      sleep: (ms) => systemClock.sleep(ms),
      now: () => systemClock.now(),
    },
  };
}

function schedule(): void {
  void api.alarms.create("tick", { periodInMinutes: 1, delayInMinutes: 1 });
}

api.runtime.onInstalled.addListener(schedule);
api.runtime.onStartup.addListener(schedule);

api.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "tick") void controller.tick();
});

api.tabs.onUpdated.addListener((_tabId, change, tab) => {
  const url = change.url ?? (change.status === "complete" ? tab.url : undefined);
  if (url) void controller.nudge(url);
});

api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Only the extension's own pages talk to the background.
  if (sender.id !== api.runtime.id || sender.tab !== undefined) return false;
  void host().then((background) => handle(message, controller, background)).then(sendResponse);
  return true;
});
