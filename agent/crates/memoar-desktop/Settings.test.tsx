// The settings pages, driven headless by `nsh test` against the stand-in
// archive and the scratch directories `agent/scripts/test-desktop.sh` sets up
// (see App.test.tsx). Every change is made inside those directories: the
// script points MEMOAR_CLI at a placeholder program and unsets the variables
// that would send an agent's config elsewhere.
//
// Each test signs in first if the machine is signed out, and the last one
// signs out again, so this file does not depend on what ran before it.
import { expect, open, test } from "nsh/test";

const STUB = "http://127.0.0.1:47613/v1";
const PASSWORD = "correct horse battery staple";
const SLOW = { timeout: 30000 };

function start() {
  return open(".", { width: 560, height: 1000, platform: "macos" });
}

type App = Awaited<ReturnType<typeof start>>;

async function signedIn(app: App) {
  await app.waitUntil(() => app.shows("id:mode") || app.shows("text:Sign in to your archive"), SLOW);
  if (app.shows("id:mode")) {
    return;
  }
  if (!app.shows("id:endpoint")) {
    await app.press("id:more-sign-in");
    await app.press("id:change-server");
    await app.waitFor("id:endpoint");
  }
  if (app.value("id:endpoint") !== STUB) {
    await app.clear("id:endpoint");
    await app.type("id:endpoint", STUB);
  }
  await app.type("id:email", "person@example.com");
  await app.type("id:password", PASSWORD);
  await app.press("id:sign-in");
  await app.waitFor("id:mode", SLOW);
}

// From the status screen to one settings page.
async function openSettings(app: App, page: string) {
  await signedIn(app);
  await app.press("id:open-settings");
  await app.waitFor(`id:open-${page}`);
  await app.press(`id:open-${page}`);
  await app.waitFor("id:back");
}

test("settings lists every page and Overview returns", async () => {
  const app = await start();
  await signedIn(app);
  await app.press("id:open-settings");
  await app.waitFor("id:open-privacy");
  const texts = app.texts();
  for (const page of ["Archive", "Connect your agents", "Sources", "Privacy", "Capture rules", "Continue here", "Check setup"]) {
    expect(texts).toContain(page);
  }
  await app.press("id:overview");
  await app.waitFor("id:mode");
});

test("masking can be changed from the window", async () => {
  const app = await start();
  await openSettings(app, "privacy");
  await app.waitUntil(() => app.texts().includes("Masked before upload"), SLOW);
  const on = () => app.texts().filter((line) => line === "On").length;
  const before = on();
  await app.press("id:mask-email");
  await app.waitUntil(() => on() === before + 1 || on() === before - 1, SLOW);
  await app.press("id:mask-email");
  await app.waitUntil(() => on() === before, SLOW);
});

test("the server page names the server and checks another", async () => {
  const app = await start();
  await openSettings(app, "server");
  expect(app.texts()).toContain("127.0.0.1:47613");
  expect(app.shows("id:new-server")).toBeFalsy();
  expect(app.shows("id:web-url-setting")).toBeFalsy();
  expect(app.texts()).not.toContain("Machine ID");
  await app.press("id:change-archive");
  await app.waitFor("id:new-server");
  await app.type("id:new-server", "127.0.0.1:47613");
  await app.press("id:check-server");
  await app.waitFor("id:server-found", SLOW);
  await app.waitFor("text:You’re already using this archive.");
  expect(app.shows("id:switch-server")).toBeFalsy();
  await app.clear("id:new-server");
  await app.waitUntil(() => !app.shows("id:server-found"), SLOW);
  expect(app.shows("id:server-found")).toBeFalsy();
});

test("the web app address can be set for a server of your own", async () => {
  const app = await start();
  await openSettings(app, "server");
  await app.press("id:archive-details");
  await app.waitFor("id:web-url-setting");
  expect(app.shows("id:new-server")).toBeFalsy();
  await app.type("id:web-url-setting", "http://127.0.0.1:47614");
  await app.press("id:save-web-url");
  await app.waitFor("text:http://127.0.0.1:47614");
  await app.clear("id:web-url-setting");
  await app.press("id:save-web-url");
  await app.waitFor("text:http://127.0.0.1:47613");
});

test("an agent is connected after its change is shown, then disconnected", async () => {
  const app = await start();
  await openSettings(app, "agents");
  await app.waitFor("id:agent-claude-code", SLOW);
  expect(app.shows("id:no-program")).toBeFalsy();
  await app.press("id:agent-claude-code");
  await app.waitFor("id:plan", SLOW);
  expect(app.texts()).toContain("Connect Claude Code");
  expect(app.texts().some((line) => line.endsWith(".claude.json"))).toBeTruthy();
  await app.press("id:apply-change");
  await app.waitFor("id:outcome", SLOW);
  expect(app.texts()).toContain("Connected Claude Code. Restart an agent that is open to load memoar.");
  await app.waitUntil(() => app.texts().includes("Connected"), SLOW);
  await app.press("id:agent-claude-code");
  await app.waitFor("id:plan", SLOW);
  expect(app.texts()).toContain("Disconnect Claude Code");
  await app.press("id:apply-change");
  await app.waitFor("text:Disconnected Claude Code.", SLOW);
});

test("connect all found shows its change and can be cancelled", async () => {
  const app = await start();
  await openSettings(app, "agents");
  await app.waitFor("id:connect-all", SLOW);
  await app.waitUntil(() => app.enabled("id:connect-all"), SLOW);
  await app.press("id:connect-all");
  await app.waitFor("id:plan", SLOW);
  expect(app.texts().some((line) => line.startsWith("Connect ") && line.includes("Claude Code"))).toBeTruthy();
  // Cancelled, never applied: other agents found here are outside scratch.
  await app.press("id:cancel-change");
  await app.waitFor("id:agent-claude-code");
});

test("automatic source sync can be changed without disabling detected agents", async () => {
  const app = await start();
  await openSettings(app, "sources");
  await app.waitFor("id:auto-manual", SLOW);
  await app.press("id:auto-manual");
  await app.waitFor("id:source-auto", SLOW);
  await app.press("id:source-auto");
  await app.waitFor("text:Sync new coding agents when detected. Individual exclusions stay off.", SLOW);
  await app.press("id:source-auto");
  await app.waitFor("text:New agents appear in Sources. Turn them on individually.", SLOW);
  expect(app.texts()).toContain("1 session file");
});

test("a source is turned off and on", async () => {
  const app = await start();
  await openSettings(app, "sources");
  await app.waitFor("id:source-claude-code", SLOW);
  expect(app.texts()).toContain("1 session file");
  await app.press("id:source-claude-code");
  await app.waitFor("text:Sync off", SLOW);
  await app.press("id:source-claude-code");
  await app.waitFor("text:1 session file", SLOW);
});

test("capture rules change how far back, what is left out and the reserve", async () => {
  const app = await start();
  await openSettings(app, "rules");
  await app.waitFor("id:reach-90d", SLOW);
  await app.press("id:reach-90d");
  await app.waitFor("text:Sessions from the last 90 days.", SLOW);
  await app.waitUntil(() => app.enabled("id:add-exclude"), SLOW);
  await app.type("id:exclude", "/scratch/**");
  await app.press("id:add-exclude");
  // A text selector that starts with a slash is a regex, so the list is read.
  await app.waitUntil(() => app.texts().includes("/scratch/**"), SLOW);
  await app.waitUntil(() => app.enabled("id:keep-0"), SLOW);
  await app.press("id:keep-0");
  await app.waitFor("text:None. Every project is captured.", SLOW);
  await app.waitUntil(() => app.enabled("id:save-reserve"), SLOW);
  await app.type("id:reserve", "lots");
  await app.press("id:save-reserve");
  await app.waitFor("id:problem", SLOW);
  await app.press("id:reach-30d");
  await app.waitUntil(() => app.texts().some((line) => line.startsWith("Sessions from the 30 days")), SLOW);
});

test("this computer receives sessions sent to it, and can stop", async () => {
  const app = await start();
  await openSettings(app, "receive");
  await app.waitUntil(() => app.texts().some((line) => line.startsWith("On. Sessions sent")), SLOW);
  await app.press("id:receive");
  await app.waitUntil(() => app.texts().some((line) => line.startsWith("Off.")), SLOW);
  await app.press("id:receive");
  await app.waitUntil(() => app.texts().some((line) => line.startsWith("On. Sessions sent")), SLOW);
});

test("check setup says what works in plain words", async () => {
  const app = await start();
  await openSettings(app, "checkup");
  await app.press("id:run-checkup");
  await app.waitFor("id:checkup-summary", SLOW);
  expect(app.shows("id:check-api_reachable")).toBeTruthy();
  expect(app.texts()).toContain("The archive answers");
  await app.press("id:back");
  await app.waitFor("id:open-checkup");
});

test("signing out at the end leaves the sign-in screen", async () => {
  const app = await start();
  await signedIn(app);
  await app.press("id:open-settings");
  await app.waitUntil(() => app.enabled("id:sign-out"), SLOW);
  await app.press("id:sign-out");
  await app.press("id:cancel-sign-out");
  expect(app.shows("id:open-privacy")).toBeTruthy();
  await app.press("id:sign-out");
  await app.press("id:sign-out");
  await app.waitFor("text:Sign in to your archive", SLOW);
});
