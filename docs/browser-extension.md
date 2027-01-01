# Browser extension

The browser extension archives the signed-in person's own chat conversations in their memoar account, from the browser they already use. It runs the same account sync engine as the desktop app. One source tree in `packages/extension` builds two packages: `dist/chromium` for Chrome, Edge, Brave, Opera, Vivaldi and Arc, and `dist/firefox` for Firefox. ChatGPT (chatgpt.com) and Claude (claude.ai) are supported. Safari comes later.

## One engine, two hosts

`agent/crates/memoar-account-sync` holds everything that decides what to fetch and what to upload: the ChatGPT and Claude adapters and their attachment rules, the pass (listing, resume, inventory, deferred skips, the file pass), pacing (1 to 3 s between requests, 400 fetches per service per UTC day, one credit per 3 min 36 s, at most 12 carried, backoff from 15 minutes doubling to a day), the state kept between passes, and the masks. It has no web view, threads, sleeping or filesystem.

A pass is a step machine (`machine::Machine`). The host asks `next(now)` for an action, does it, and feeds the answer back:

| Action | Desktop app | Extension |
| --- | --- | --- |
| `Fetch(request)` | the signed-in web view | `scripting.executeScript` in an open tab of the service, else the background with the service's host permission |
| `Wait(duration)` | `thread::sleep` | `setTimeout` |
| `Store`, `StoreFile` | the offline queue | masked into the extension's outbox |
| `Stored { id }` | the kept conversation file | none: uploaded conversations are not kept |
| `Checkpoint(state)` | `state.json` | extension storage, the same JSON |

The desktop app drives it with `engine::run`, a blocking loop over the same machine. The extension drives it from JavaScript through `agent/crates/memoar-account-sync-wasm`, compiled to WebAssembly with wasm-bindgen (`generated/`, packaged as `core.wasm`). The adapters stay synchronous code that calls `Transport::send`: the machine runs an adapter call against the answers it has and suspends it at the first request it has none for, so the desktop app's ten unverified adapters run on the same engine unchanged.

What the extension still does itself is browser glue: requests in the page, storage, alarms, permissions, the popup, sign-in and the upload HTTP calls. One piece of service knowledge is copied: an extension may not evaluate script text, so the engine names the header a request needs (`chatgpt-bearer`) and `src/transport/page-request.ts` holds its own copy of ChatGPT's header script.

Parity is tested. The core crate runs `tests/fixtures/pass-scenarios.json` and `masking-golden.json` natively. `packages/extension/test/wasm-parity.test.ts` runs the same fixtures, and the archive's secret corpus, through the WebAssembly build and the extension's own pass runner.

## Masks

Masking runs in the extension before anything is queued, always, with the capture agent's rules from the shared crate: credentials (the catalogue the archive is held to in `server/test/fixtures/secret-scanner/`), email addresses and home folder paths. Credentials are on by default. Attachment files are masked only when their media type is text. Bytes that cannot be masked safely are refused.

Each queued entry records the masks it was masked with. If the person makes the masks stricter before it is uploaded, it is masked again with the stricter set, and dropped if it cannot be. Nothing goes up under masks weaker than the current ones.

## Accounts

Everything per account (sync state, the services switched on, the upload queue) is stored under the binding of the archive URL and the account on it (the user id from `/auth/me`, else the machine the sign-in registered). A pass or an upload belongs to the binding it started under and stops at its next step when the person signs out or signs in to another account. Signing in to another account starts with every service off and an empty queue. What the first account queued stays bound to it and goes up only when that account signs in again.

## Sign-in and upload

Sign-in is `memoar login`'s: the device grant, `POST /machines` with `platform: "browser-extension"`, and an API key scoped to `archive:read`, `archive:write`, `ingest:write` and `machines:write`. It works with the hosted archive or a self-hosted URL, whose host permission is asked for at sign-in. Upload is the capture agent's delta pass: `/ingest/delta`, `PUT /ingest/artifacts/{sha256}` whole and uncompressed, then `/ingest/manifests`, with the receipt checked. No contract change was needed.

## Running next to the desktop app

The desktop app registers no native messaging host, and the extension does not talk to it. Each client keeps its own 400 fetches per service per UTC day, so one account can see up to 800 a day from a computer running both. The archive still files a conversation from either client as one session: sessions are keyed by tenant, source and the service's native conversation id. Identical masked bytes are not uploaded twice.

## Browser differences

| | Chromium | Firefox |
| --- | --- | --- |
| Background | module service worker | event page of classic scripts |
| Minimum version | 120 | 128 (ESR that reads `optional_host_permissions` in Manifest V3) |
| Add-on id | assigned by the store | `extension@memoar.dev` |
| Host permission for the hosted archive | granted at install | asked for at sign-in |
| Storage key listing | `storage.local.getKeys` | every item read once |

Both manifests allow `'wasm-unsafe-eval'` for extension pages, which compiling the engine needs. Permission requests are the first call in each click handler, because Firefox grants them only synchronously inside the user's gesture.

## Build and load

The build needs the Rust target and the wasm-bindgen CLI at the version the crate pins:

```
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.132 --locked
npm run build --workspace @memoar/extension          # generated/, dist/chromium, dist/firefox
node packages/extension/scripts/build.mjs --zip      # and a zip of each
```

Chrome, Edge, Brave, Opera, Vivaldi: open the extensions page (`chrome://extensions`, `edge://extensions`, `brave://extensions`), turn on developer mode, choose **Load unpacked** and pick `packages/extension/dist/chromium`.

Firefox: open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on** and pick `packages/extension/dist/firefox/manifest.json`.

## Adding a service

Move the desktop adapter from `agent/crates/memoar-desktop/src/account_sync/<service>.rs` into `memoar-account-sync`, add it to `verified_services()` once a real account has synced through it, and, if the page computes a header, add its kind to `header_kind` and to `page-request.ts`.
