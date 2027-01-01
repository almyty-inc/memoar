// The window, driven headless by `nsh test`: each test opens the Rust root
// (`nsh.json` "root") and works it as a person would.
//
// Run through `agent/scripts/test-desktop.sh`, which points the app at scratch
// directories (MEMOAR_CONFIG_DIR, MEMOAR_DATA_DIR, MEMOAR_CAPTURE_HOME), puts
// one Claude Code session in the capture home and starts the stand-in archive
// (`examples/stub_archive.rs`) at STUB. The tests share those directories and
// run in order, as a person's day with the app would. The settings pages are
// in Settings.test.tsx.
import { expect, open, test } from "nsh/test";

const STUB = "http://127.0.0.1:47613/v1";
const DOWN = "http://127.0.0.1:1/v1";
const PASSWORD = "correct horse battery staple";
const SLOW = { timeout: 30000 };

function start() {
  return open(".", { width: 560, height: 1000, platform: "macos" });
}

type App = Awaited<ReturnType<typeof start>>;

// The hosted server shows as one line with "Change", which reveals the field.
async function showServerField(app: App) {
  if (!app.shows("id:endpoint")) {
    await app.press("id:more-sign-in");
    await app.press("id:change-server");
    await app.waitFor("id:endpoint");
  }
}

// The form starts empty except for the address, which is the one this machine
// used last. That is kept when it is already right: `clear` empties a field
// headless, but NSH 0.2.0's macOS host removes one character, so a run with
// `--target macos` would otherwise type after what was there.
async function signIn(app: App, endpoint: string, email: string, password: string) {
  await app.waitFor("text:Sign in to your archive", SLOW);
  await showServerField(app);
  if (app.value("id:endpoint") !== endpoint) {
    await app.clear("id:endpoint");
    await app.type("id:endpoint", endpoint);
  }
  expect(app.value("id:endpoint")).toBe(endpoint);
  await app.type("id:email", email);
  await app.type("id:password", password);
  await app.press("id:sign-in");
}

test("a first sign-in starts at the hosted archive", async () => {
  const app = await start();
  await app.waitFor("text:Sign in to your archive", SLOW);
  expect(app.texts()).toContain("Server: memoar.dev");
  expect(app.shows("id:use-api-key")).toBeFalsy();
  await app.press("id:more-sign-in");
  expect(app.shows("id:endpoint")).toBeFalsy();
  await app.press("id:change-server");
  await app.waitFor("id:endpoint");
  expect(app.value("id:endpoint")).toBe("https://api.memoar.dev/v1");
});

test("a server of your own is checked and its version shown", async () => {
  const app = await start();
  await app.waitFor("text:Sign in to your archive", SLOW);
  await showServerField(app);
  await app.clear("id:endpoint");
  await app.type("id:endpoint", "127.0.0.1:47613");
  await app.press("id:check-server");
  await app.waitFor("id:server-found", SLOW);
  expect(app.texts()).toContain(`Found a memoar archive, version 0.5.2, at ${STUB}.`);
  // The address that answered replaces what was typed.
  expect(app.value("id:endpoint")).toBe(STUB);
  expect(app.texts()).toContain("Server: 127.0.0.1:47613");
});

test("a server that does not answer is said before sign-in", async () => {
  const app = await start();
  await app.waitFor("text:Sign in to your archive", SLOW);
  await showServerField(app);
  await app.clear("id:endpoint");
  await app.type("id:endpoint", "127.0.0.1:1");
  await app.press("id:check-server");
  await app.waitFor("id:server-problem", SLOW);
  expect(app.texts().some((line) => line.startsWith("No memoar archive answers at http://127.0.0.1:1/v1."))).toBeTruthy();
  await app.press("id:use-hosted");
  await app.waitFor("text:Server: memoar.dev");
});

// Offered beside the password form. Not pressed here: pressing it opens the
// real browser, which a headless run must not do. The flow behind it is
// covered in tests/flow.rs.
test("a browser sign-in is offered", async () => {
  const app = await start();
  await app.waitFor("text:Sign in to your archive", SLOW);
  await app.waitFor("id:sign-in-browser");
  expect(app.texts()).toContain("Sign in with browser");
});

test("an empty form says what is missing", async () => {
  const app = await start();
  await app.waitFor("text:Sign in to your archive", SLOW);
  await showServerField(app);
  await app.clear("id:endpoint");
  await app.press("id:sign-in");
  await app.waitFor("id:sign-in-error");
  expect(app.texts()).toContain("Enter the archive's address.");
});

test("an archive that is down fails sign-in and says where it looked", async () => {
  const app = await start();
  await signIn(app, DOWN, "person@example.com", PASSWORD);
  await app.waitFor("id:sign-in-error", SLOW);
  expect(app.texts()).toContain(
    `Cannot reach the archive at ${DOWN}. Check the address and that the server is running.`,
  );
  expect(app.shows("id:mode")).toBeFalsy();
});

// The detail names the archive that refused, as `memoar login` does.
test("a wrong password is refused and the archive that refused it is named", async () => {
  const app = await start();
  await signIn(app, STUB, "person@example.com", "not the password");
  await app.waitFor("text:The archive did not accept these credentials. Check them and try again.", SLOW);
  expect(app.texts()).toContain("127.0.0.1:47613 did not accept that email and password (HTTP 401)");
});

test("signing in captures at once and shows what was uploaded", async () => {
  const app = await start();
  await signIn(app, STUB, "person@example.com", PASSWORD);
  await app.waitFor("id:mode", SLOW);
  await app.waitFor("text:1 session file uploaded", SLOW);
  const texts = app.texts();
  expect(texts).not.toContain(STUB);
  expect(texts).toContain("Sync active");
  expect(texts).toContain("1 session file uploaded");
  expect(texts).toContain("Sources");
  expect(texts.some((line) => line.includes("Claude Code"))).toBeTruthy();
  expect(texts).toContain("Connect account…");
  expect(app.shows("id:overview-source-claude-code")).toBeTruthy();
});

test("detected coding agents stay visible when sync is off", async () => {
  const app = await start();
  await app.waitFor("id:overview-source-claude-code", SLOW);
  await app.press("id:overview-source-claude-code");
  await app.waitFor("text:Sync off", SLOW);
  await app.press("id:overview-source-claude-code");
  await app.waitFor("text:1 session file uploaded", SLOW);
});

test("manage sources starts with detected agents and keeps other sources optional", async () => {
  const app = await start();
  await app.waitFor("id:manage-sources", SLOW);
  await app.press("id:manage-sources");
  await app.waitFor("id:source-claude-code", SLOW);
  await app.waitFor("id:show-undetected", SLOW);
  expect(app.shows("id:source-codex")).toBeFalsy();
  await app.press("id:show-undetected");
  await app.waitFor("id:source-codex", SLOW);
  await app.press("id:back");
  await app.waitFor("id:manage-sources", SLOW);
});

test("capture now runs again and keeps the totals", async () => {
  const app = await start();
  await app.waitFor("id:mode", SLOW);
  await app.waitUntil(() => app.enabled("id:capture-now"), SLOW);
  await app.press("id:capture-now");
  await app.waitUntil(() => app.texts().includes("Sync now") && app.texts().includes("1 session file uploaded"), SLOW);
  expect(app.texts()).toContain("1 session file uploaded");
  expect(app.shows("id:capture-error")).toBeFalsy();
});

test("pausing stops the timer and resuming starts it", async () => {
  const app = await start();
  await app.waitFor("id:mode", SLOW);
  await app.press("id:pause");
  await app.waitFor("text:Sync paused");
  expect(app.texts()).toContain("Resume");
  expect(app.enabled("id:capture-now")).toBeFalsy();
  await app.press("id:chat-accounts");
  await app.waitFor("id:sync-chatgpt", SLOW);
  expect(line(app, "Resume from the overview")).toBeTruthy();
  expect(app.enabled("id:sync-chatgpt")).toBeFalsy();
  await app.press("id:overview");
  await app.press("id:pause");
  await app.waitFor("text:Pause");
});

// Chat accounts (account sync). agent/scripts/test-desktop.sh seeds ChatGPT as
// synced with three chats and Claude as signed out, and turns the web view
// off, so nothing here opens a sign-in window or reaches a real service.
async function chatAccounts(app: Awaited<ReturnType<typeof start>>) {
  await app.waitFor("id:mode", SLOW);
  await app.press("id:chat-accounts");
  await app.waitFor("text:Chat accounts", SLOW);
}

const line = (app: Awaited<ReturnType<typeof start>>, words: string) =>
  app.texts().some((text) => text.includes(words));

/** ChatGPT's status line once it has synced, however long ago that was. */
const synced = (app: Awaited<ReturnType<typeof start>>) =>
  line(app,"3 chats") && app.texts().some((text) => /^synced .+/.test(text));

test("chat accounts lists each service and its sync status", async () => {
  const app = await start();
  await chatAccounts(app);
  await app.waitUntil(() => line(app, "3 chats"), SLOW);
  const texts = app.texts();
  expect(texts).toContain("ChatGPT");
  expect(texts).toContain("Claude");
  // The script stamps the sync when it starts, so on a slow runner this test
  // can read "1 minute ago" rather than "just now".
  expect(synced(app)).toBeTruthy();
  expect(texts).toContain("needs sign-in");
  expect(texts.some((text) => /terms apply|syncs your own/i.test(text))).toBeFalsy();
  // Signed out, Claude offers to sign in again rather than to sync.
  expect(app.shows("id:sign-in-claude")).toBeTruthy();
  expect(app.shows("id:sync-claude")).toBeFalsy();
  expect(app.shows("id:sync-chatgpt")).toBeTruthy();
  // No web view in this run, which the page says.
  expect(line(app, "Chat sign-in and sync are disabled for this run.")).toBeTruthy();
  expect(line(app, "WebView2")).toBeFalsy();
});

test("attachment progress and a file search stay separate from chat uploads", async () => {
  const app = await start();
  await app.waitFor("id:mode", SLOW);
  await app.waitFor("id:overview-chatgpt", SLOW);
  expect(line(app, "1 pending · 1 skipped")).toBeFalsy();
  await chatAccounts(app);
  await app.waitUntil(() => line(app, "1 pending · 1 skipped"), SLOW);
  await app.waitFor("id:more-chatgpt", SLOW);
  expect(line(app, "no longer available")).toBeFalsy();
  await app.press("id:more-chatgpt");
  await app.waitUntil(() => line(app, "no longer available"), SLOW);
  await app.waitFor("id:find-file-chatgpt", SLOW);
  await app.type("id:find-file-chatgpt", "diagram");
  await app.waitFor("id:sync-file-0-chatgpt", SLOW);
  expect(line(app, "diagram.png")).toBeTruthy();
  expect(app.enabled("id:sync-file-0-chatgpt")).toBeFalsy();
});

for (const [width, height] of [[560, 680], [800, 600], [1200, 800]]) {
  test(`account details and provider search stay navigable at ${width} × ${height}`, async () => {
    const app = await open(".", { width, height, platform: "macos" });
    await chatAccounts(app);
    await app.waitFor("id:more-chatgpt", SLOW);
    await app.press("id:more-chatgpt");
    await app.waitFor("id:find-file-chatgpt");
    await app.press("id:add-account");
    await app.waitFor("id:provider-search");
    expect(app.shows("id:disconnect-chatgpt")).toBeFalsy();
    await app.type("id:provider-search", "zzzzzz");
    await app.waitFor("text:No matching providers.");
    await app.press("id:add-account");
    await app.waitFor("id:more-chatgpt");
    expect(app.shows("id:find-file-chatgpt")).toBeFalsy();
    await app.press("id:open-settings");
    await app.waitFor("id:open-privacy");
    expect(app.shows("id:more-chatgpt")).toBeFalsy();
    await app.press("id:overview");
    await app.waitFor("id:mode");
    await app.press("id:manage-accounts");
    await app.waitFor("id:provider-search");
    await app.press("id:overview");
    await app.waitFor("id:mode");
    await app.press("id:overview-chatgpt");
    await app.waitFor("id:find-file-chatgpt");
    await app.press("id:overview");
    await app.waitFor("id:mode");
    await app.press("id:chat-accounts");
    await app.waitFor("id:more-chatgpt");
    expect(app.shows("id:find-file-chatgpt")).toBeFalsy();
  });
}

test("a chat account can be paused and resumed", async () => {
  const app = await start();
  await chatAccounts(app);
  await app.waitFor("id:pause-chatgpt", SLOW);
  await app.press("id:pause-chatgpt");
  await app.waitUntil(() => line(app, "paused") && line(app, "3 chats"), SLOW);
  expect(app.texts()).toContain("Resume");
  await app.press("id:pause-chatgpt");
  await app.waitUntil(() => synced(app), SLOW);
});

test("disconnecting a chat account forgets it and offers to connect again", async () => {
  const app = await start();
  await chatAccounts(app);
  await app.waitFor("id:more-claude", SLOW);
  expect(app.shows("id:disconnect-claude")).toBeFalsy();
  await app.press("id:more-claude");
  await app.press("id:disconnect-claude");
  await app.waitFor("id:cancel-disconnect-claude");
  expect(line(app, "Disconnect Claude?")).toBeTruthy();
  await app.press("id:cancel-disconnect-claude");
  expect(app.shows("id:sign-in-claude")).toBeTruthy();
  await app.press("id:disconnect-claude");
  await app.press("id:confirm-disconnect-claude");
  await app.waitUntil(() => !app.shows("id:sign-in-claude"), SLOW);
  await app.press("id:add-account");
  await app.waitFor("id:connect-claude", SLOW);
  expect(app.shows("id:more-chatgpt")).toBeFalsy();
  await app.type("id:provider-search", "clau");
  expect(app.shows("id:connect-claude")).toBeTruthy();
  expect(app.shows("id:connect-grok")).toBeFalsy();
  expect(app.texts()).not.toContain("not connected");
  expect(app.texts()).toContain("Connect");
  await app.press("id:add-account");
  await app.waitFor("id:more-chatgpt", SLOW);
  await app.press("id:overview");
  await app.waitFor("id:mode", SLOW);
});

test("signing out returns to sign-in and keeps the address", async () => {
  const app = await start();
  await app.waitFor("id:mode", SLOW);
  expect(app.shows("id:sign-out")).toBeFalsy();
  await app.press("id:open-settings");
  await app.waitUntil(() => app.enabled("id:sign-out"), SLOW);
  await app.press("id:sign-out");
  await app.waitFor("id:cancel-sign-out");
  await app.press("id:sign-out");
  await app.waitFor("text:Sign in to your archive", SLOW);
  expect(app.value("id:endpoint")).toBe(STUB);
});

test("a revoked key stops capture and asks for a new sign-in", async () => {
  const app = await start();
  await signIn(app, STUB, "revoked@example.com", PASSWORD);
  await app.waitFor("id:capture-error", SLOW);
  const texts = app.texts();
  expect(texts).toContain(
    "The archive no longer accepts this machine's key. Capture has stopped. Sign in again to resume.",
  );
  expect(texts).toContain("Capture has stopped.");
  expect(app.enabled("id:capture-now")).toBeFalsy();
  await app.press("id:sign-in-again");
  await app.waitFor("text:Sign in to your archive", SLOW);
});

test("an API key signs in as memoar login --token does", async () => {
  const app = await start();
  await app.waitFor("text:Sign in to your archive", SLOW);
  if (!app.shows("id:use-api-key")) await app.press("id:more-sign-in");
  await app.press("id:use-api-key");
  await app.waitFor("id:api-key");
  await app.type("id:api-key", "memoar_stub-api-key");
  await app.press("id:sign-in");
  await app.waitFor("id:mode", SLOW);
  expect(app.shows("id:sign-out")).toBeFalsy();
  await app.press("id:open-settings");
  await app.waitUntil(() => app.enabled("id:sign-out"), SLOW);
  await app.press("id:sign-out");
  await app.waitFor("id:cancel-sign-out");
  await app.press("id:sign-out");
  await app.waitFor("text:Sign in to your archive", SLOW);
});
