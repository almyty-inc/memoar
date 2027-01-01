# Browser extension

The browser extension archives the signed-in person's own chat conversations in their memoar account, the way the desktop app's account sync does, from the browser they already use. One source tree in `packages/extension` builds two packages: `dist/chromium` for Chrome, Edge, Brave, Opera, Vivaldi and Arc, and `dist/firefox` for Firefox. ChatGPT (chatgpt.com) and Claude (claude.ai) are supported. Safari comes later.

## What it reuses from the desktop app

| Part | Desktop app | Extension |
| --- | --- | --- |
| Service adapters | `account_sync/chatgpt.rs`, `claude.rs`, `*_files.rs` | `src/services/` with the same endpoints, source ids (`chatgpt-web`, `claude-web`, `<source>-file`) and `verified` flags |
| Pass, listing, resume, inventory | `engine.rs`, `inventory.rs` | `src/sync/engine.ts`, `changes.ts` |
| Pacing | `pacing.rs`: 1 to 3 s between requests, 400 fetches per service per UTC day, one credit per 3 min 36 s, at most 12 carried, backoff from 15 min doubling to a day | `src/sync/pacing.ts`, same numbers |
| Attachments | `file_pass.rs`, `files.rs` | `src/sync/file-pass.ts`, same credits, retries and 64 MiB limit |
| The in-page request | `web/script.rs` | `src/transport/page-request.ts`, injected with `scripting.executeScript` |
| Masks | `memoar-daemon/src/redaction.rs` and the shared secret catalogue | `src/mask/`, which imports `server/src/secret-catalogue.ts` and `secret-value.ts` |
| Sign-in | `memoar login`: device grant, `POST /machines`, a capture-scoped API key | `src/archive/sign-in.ts`, the same routes |
| Upload | the queue's delta pass: `/ingest/delta`, `PUT /ingest/artifacts/{sha256}`, `/ingest/manifests` | `src/archive/uploader.ts`, whole uncompressed bodies |

No contract change was needed. The machine registers with `platform: "browser-extension"`, a free string in the contract.

## Requests to the chat services

Each request runs inside an open tab of the service, in the extension's isolated world, so it carries the site's cookies as the site's own UI does. ChatGPT's access token is read from `/api/auth/session` inside that page and kept there. With no tab open, the same function runs in the background with the service's host permission. A signed file link on another origin carries no cookies and always runs in the background.

A service is off until the person switches it on in the popup, which asks for that service's host permission inside the click. Nothing is read from a service that was not switched on.

Opening or moving within a conversation on a switched-on service nudges a pass, at most every five minutes. Passes also run on the desktop schedule: every 30 minutes, every 15 during a backfill. Every pass spends the same daily credits.

## Masking

Masking runs in the extension before anything is queued, always, whether or not the desktop app is installed. Three switches, the desktop app's: credentials, email addresses, home folder paths. Credentials are on by default. The other two start off, as in a fresh desktop install.

The credential rules are the archive's own catalogue, held to `server/test/fixtures/secret-scanner/corpus.json`, the same corpus the capture agent is held to. Email and path masking are ported from `redaction.rs`, with V8 regular expressions that spell out Rust's Unicode `\w`, `\s` and `\b`. Both sides are tested against `agent/crates/memoar-daemon/tests/fixtures/masking-golden.json` (`src/tests/redaction_golden.rs` and `test/masking-golden.test.ts`).

Attachment files are masked only when their media type is text, as in the desktop queue. Bytes that are not UTF-8 are refused when a lossy reading shows something a mask would remove.

## Running next to the desktop app

The desktop app registers no native messaging host today. The extension therefore does not depend on one:

- **Duplicates.** The archive files a session by tenant, source and the service's native conversation id (`session_identities`). The same conversation uploaded by the desktop app and by the extension is one session. When both masked it the same way, the bytes are identical and the delta answer skips the upload. When their masks differ, the archive keeps both captures of the one session.
- **The daily cap.** Each client enforces 400 fetches per service per UTC day on its own. With both running on the same account, the account can see up to 800 fetches a day from this computer. There is no shared counter without a local channel.
- **Masks.** The extension uses its own switches.

`src/desktop-peer.ts` holds the client side of a version 1 protocol for a future host named `dev.memoar.desktop`. Once a desktop build ships it, the extension skips conversations the desktop holds at the same change stamp, counts the desktop's fetches today against one shared 400, and masks with the desktop's settings. The host would be registered by the desktop installer: a JSON manifest in each browser's `NativeMessagingHosts` directory on macOS and Linux (`allowed_origins` with the Chromium extension id, `allowed_extensions` with `extension@memoar.dev` for Firefox), and registry keys under `HKCU\Software\<browser>\NativeMessagingHosts` on Windows. `nativeMessaging` is an optional permission, so no browser asks for it today.

## Browser differences

| | Chromium | Firefox |
| --- | --- | --- |
| Background | module service worker | event page of classic scripts |
| Minimum version | 120 | 128 (ESR that reads `optional_host_permissions` in Manifest V3) |
| Add-on id | assigned by the store | `extension@memoar.dev` |
| Host permission for the hosted archive | granted at install | asked for at sign-in, since Manifest V3 host permissions can be held back |
| Storage key listing | `storage.local.getKeys` | every item read once |

Permission requests are the first call in each click handler, because Firefox grants them only synchronously inside the user's gesture.

## Build and load

```
npm run build --workspace @memoar/extension          # dist/chromium and dist/firefox
node packages/extension/scripts/build.mjs --zip      # and a zip of each
```

Chrome, Edge, Brave, Opera, Vivaldi: open the extensions page (`chrome://extensions`, `edge://extensions`, `brave://extensions`), turn on developer mode, choose **Load unpacked** and pick `packages/extension/dist/chromium`.

Firefox: open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on** and pick `packages/extension/dist/firefox/manifest.json`.

## Adding a service

Port the desktop adapter to `src/services/<service>.ts` implementing `Service`, with the desktop's `id`, `source` and `verified` value, add it to `SERVICES` in `src/services/registry.ts`, and add its header kind to `page-request.ts` if the page computes one. The ten unverified desktop adapters are not in the extension yet.
