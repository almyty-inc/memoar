# Account sync

Account sync brings conversations from a person's own chat accounts into memoar without exports. It runs in the desktop app. ChatGPT (chatgpt.com) and Claude (claude.ai) are supported.

Gemini (gemini.google.com), Microsoft Copilot (copilot.microsoft.com), Microsoft 365 Copilot Chat (m365.cloud.microsoft), Perplexity (perplexity.ai threads), Grok (grok.com), Le Chat (chat.mistral.ai), DeepSeek (chat.deepseek.com), Qwen (chat.qwen.ai), Kimi (www.kimi.com) and Z.ai (chat.z.ai) are also listed, marked unverified. Their endpoints come from open-source exporters, cited in each adapter, and were not checked against a real account. The page says so under each one. Each stays opt-in like the others. Set `verified: true` in a service's `ServiceInfo` once a real account has synced through it. Grok fetches attachment files from `assets.grok.com`. Qwen and Kimi files are downloaded where their file host lets the web view read them. DeepSeek files are not downloaded: their host sends no CORS headers. The CLI names them `perplexity`, `grok`, `lechat`, `deepseek`, `qwen`, `kimi` and `zai`. MiniMax is not implemented: its web API signs every request with headers the page computes.

## From the terminal

Run `memoar chats connect claude` or `memoar chats connect chatgpt` to sign in through the same local window as Desktop. On macOS the command can launch Memoar from Applications. On other platforms start Desktop first. Both clients must use the same Memoar configuration and data directory. Sign-in stays in that window, including any second factor.

Use `memoar chats status` for saved and uploaded chat counts. Use `memoar status` to include coding agents. Local counts are distinct captured files on this machine. A single file can contain multiple sessions. A chat continued weeks later keeps its original session link. Once a newer revision enters the queue, the previous upload no longer counts as current.

Run `memoar chats sync claude` to request an import. The result `started` means Desktop accepted the work. Check status for progress. A provider cooldown or a daily limit returns `waiting`. The same commands accept `chatgpt`. Use `pause`, `resume` or `disconnect` in place of `sync` to manage the account. Disconnect removes the local sign-in and progress. Uploaded chats stay in the archive.

For session-only capture, set `capture.syncInstructions` to `false` in the local config. This skips standalone instruction files in both clients. Source switches, exclusions and masking continue to apply.
In Chat accounts, open More and search for a pending file by name or provider ID. In the CLI, use `memoar chats sync chatgpt --file-id <ID>` with the file ID from the attachment reference. Use matching desktop and CLI builds. This moves the file to the front of the eligible downloads for one pass. Conversations still go first. If they use the remaining allowance, the file stays pending. Neither action resets a cooldown or retries a skipped file.

## One scheduler per profile

With Desktop open, the regular CLI background service finishes its current pass and waits. Desktop handles automatic capture, pause and manual sync. Quitting Desktop releases its operating system lock. The service then reloads the configuration and takes over. A one-time CLI backfill finishes under its own lock. Desktop displays progress and takes over after the lock is released. An explicit date or source restriction is never silently merged into a different sync.

## How it works

1. The person opens **Chat accounts** and presses **Connect ChatGPT** or **Connect Claude**. Memoar first checks the saved session with that provider. A verified account goes straight to sync. If the person is signed out, a native sign-in window opens in WKWebView on macOS 14 and later, WebView2 on Windows or WebKitGTK 6 on Linux. Popups for Microsoft Entra, Google or MFA share the same session.
2. While the sign-in window is open, a background worker checks the account every few seconds, even when Memoar’s main window is hidden. It closes the window once the provider confirms the account. Closing it yourself cancels verification. If the check fails, Memoar reports the problem and keeps the saved session for the next attempt.
3. A pass asks the endpoints the site's own UI asks: the list of conversations, newest change first, then each conversation whose change stamp differs from the one kept. The request runs as `fetch` inside the service's own page, in an isolated script world, so it carries the session's cookies as the site does. A token the site keeps in the page (ChatGPT's access token) is read by a script in the page and never reaches the app.
4. Each conversation is written as the service sent it, byte for byte, to `<data dir>/account-sync/<service>/conversations/<id>.json` and queued under the service's source id (`chatgpt-web`, `claude-web`). The next capture uploads it like any session file, with the masks the machine is set to.
5. On the server, `chatgpt-web` and `claude-web` parsers turn each conversation into a canonical session. A shape they do not know is kept as raw bytes with a diagnostic, to be parsed again later.
6. The files a stored conversation attaches (images, PDFs, documents) are listed in `state.json` by the service's own file id and downloaded after the pass's conversations, from the credits they left. Claude files come from the conversation's own asset paths on claude.ai: the original, else the PDF rendering, else the preview, never the thumbnail. An attachment whose text is already in the conversation is skipped. A ChatGPT file takes two requests: the download link with the page's bearer header, then the signed link without it, and without cookies when the link is on another origin. Each file is written to `files/<file id>` and queued under `chatgpt-web-file` or `claude-web-file` with its media type and name. The masks apply only to text files. A file larger than 64 MiB, one the service no longer has (404), one whose host refuses the web view, or one that failed five times is recorded as not fetched and never guessed at. Other failures wait an hour, then two, four and eight. The page shows "Files: x of y archived".

## Pacing

- Memoar normally sends one request at a time with a randomized pause of 1 to 3 seconds. ChatGPT and Claude have separate budgets and waits.
- Memoar allows up to 400 fetch requests per service per UTC day. Each conversation fetch attempt uses one credit, and each file request uses one too, so a ChatGPT file costs two. Conversations go first and files get the credits a pass leaves. One credit returns every 3 minutes and 36 seconds, up to 12. This allows about 8 or 9 more chats every 30 minutes during a large import. **Sync now** and restarting the app respect the same limits. The desktop shows local times.
- Every 30 minutes Memoar checks the newest changes first. During a backfill it stops listing once it has enough work for this batch. If the newest chat is unchanged, it can resume at the last unfinished page. A final check from the top catches moved conversations before marking history complete. After that it can stop at the first page with an unchanged conversation.
- On upgrade from 0.5.3, the first pass checks the list again to catch conversations missed by earlier syncs. Saved change stamps prevent duplicate downloads.
- A 429 or a throttling 403 stops the pass. Memoar honors `Retry-After` in seconds or as an HTTP date. Without a usable header the wait starts at 15 minutes. Consecutive throttles impose a minimum of 30 minutes, then an hour, doubling up to a day. Longer provider waits always win. This also applies to sign-in checks. Each throttle halves the batch and doubles the request delay, down to 3 chats at 4 to 12 seconds apart. Each successful batch restores one step. Connection failures retry after five minutes.
- HTTP 401 (403 for claude.ai's organization list) marks the service **needs sign-in** and nothing runs until the person signs in again.
- A conversation in a shape the code does not read is skipped and tried again on the next pass. A list in an unknown shape fails the pass with the name of the missing field.

## What is kept and where

| What | Where |
| --- | --- |
| Progress: change stamps, today's count, the last pass's result | `<data dir>/account-sync/<service>/state.json` |
| Attachment files, named by the service's own file id | `<data dir>/account-sync/<service>/files/` |
| Fetched conversations | `<data dir>/account-sync/<service>/conversations/` |
| Cookies and site storage on Linux and Windows | `<data dir>/account-sync/<service>/web/` |
| Cookies and site storage on macOS | WebKit's per-app store for the identifier derived from the service id (`WKWebsiteDataStore dataStoreForIdentifier:`). WebKit does not let an app choose that directory. |

No cookie, token or response body is logged, written to `state.json` or uploaded other than as the conversation itself. **Disconnect** deletes the service's web view store and its progress. Chats and attachments the archive already acknowledged stay archived. Those still queued are held at once and then removed from the queue, so a later connection never sends them to another account or another archive. Connecting again fetches the history anew.

You can connect, pause or disconnect each service separately. **Pause** holds the service's queued chats and attachments where they are. Uploads stop before the next request, a body already being sent is finished, and nothing is charged a retry. **Resume** sends them with the next sync. A pause in the desktop app holds every upload the same way, including a `memoar sync` run in a terminal, which then exits with `MEMOAR_PAUSED` and sends nothing. The hold is read again right before every request leaves the machine. That covers a retry after a rate limit, the whole file sent after a refused append, a request whose machine token was just renewed, the manifest, the question for the archived project folders and each instruction file. A pause that comes during any of these stops the request before it is sent. Nothing held is counted as a failure or delays the upload later. After resume each held upload is sent once.

## Code

| Part | File |
| --- | --- |
| The engine, shared with the browser extension: no I/O, a step machine the host drives | `agent/crates/memoar-account-sync` (`machine.rs`, `engine.rs`), driven here by `engine::run` |
| A verified service: sign-in page, signed-in check, list, fetch | `memoar-account-sync/src/{chatgpt,claude}.rs` and `*_files.rs` |
| An unverified service | `agent/crates/memoar-desktop/src/account_sync/<service>.rs` |
| The service trait and HTTP status handling | `memoar-account-sync/src/service.rs` |
| One pass: incremental listing, fetching, outcomes | `memoar-account-sync/src/engine.rs`, tested in `account_sync/engine_tests.rs` with a fake transport and in the crate with `tests/fixtures/pass-scenarios.json` |
| Attachment files: listing, downloads, per-file backoff | `memoar-account-sync/src/{files,file_pass}.rs`, tested in `account_sync/files_tests.rs` |
| Pacing, jitter, daily cap, backoff | `memoar-account-sync/src/pacing.rs` |
| State | `memoar-account-sync/src/state.rs`, on disk through `account_sync/state.rs` |
| Queue writing | `account_sync/sink.rs` |
| Status line | `account_sync/status.rs` |
| Web views per platform | `account_sync/web/{macos,macos_window,windows,windows_view,linux}.rs`, `script.rs` |
| The page | `src/ui/chat_accounts.rs`, state in `account_sync/control.rs` |
| Server parsers | `server/libs/parsers/src/{chatgpt-web,claude-web,claude-web-content,perplexity-web,grok-web,lechat-web,deepseek-web,qwen-web,kimi-web,zai-web}.ts`, shared parts in `web-session.ts` and `open-webui-history.ts` |
| Unverified services' passes against a fake transport | `account_sync/web_services_tests.rs` |

`cargo run --example web_probe` drives the platform's web view against a local stand-in site: page load, cookies, header scripts, statuses, `Retry-After` and the sign-in window. It never contacts a real service.

## Adding a service

A service is one Rust file on the desktop and one parser on the server.

1. **Find the endpoints** the site's own UI calls, in a browser where you are signed in to your own account: the conversation list (and how it pages), one conversation, and how the page authenticates (cookie only, or a bearer token the page reads from somewhere). Do not script against an account that is not yours.
2. **Write `account_sync/<service>.rs`** implementing `Service`:
   - `ServiceInfo`: `id`, `name`, `source` (`<service>-web`), `file_source` (`<service>-web-file`), `home` (a light page on the API's origin, such as `robots.txt`), `sign_in`.
   - `account`: a cheap signed-in check. Map the service's "not signed in" answer to `SyncError::SignedOut`.
   - `list`: one page, newest change first, with a cursor for the next. Each item needs an id and a change stamp.
   - `fetch`: the conversation's bytes exactly as sent. Check only that the shape is the one the parser reads, and return `SyncError::Shape` naming the missing field otherwise.
   - If the site sends a bearer token, write a header script (see `chatgpt.rs`) that reads it inside the page and returns the headers, or `null` when there is none. A token that goes in a form body instead takes a form script (`Request::with_form`, see `gemini.rs`), which returns the text to append.
   - Until the endpoints were checked against a real account, set `verified: false` in `ServiceInfo`.
   - If messages attach files, return a `Files` implementation from `files()` (see `claude_files.rs` and `chatgpt_files.rs`): the attachments a stored conversation names, and how one is downloaded.
   - Unit tests for paging and shape errors. Run a pass against a fake transport in `engine_tests.rs`.
3. **Register it** in `SERVICES` in `account_sync/mod.rs`. The page, pacing and state come with it.
4. **Server**: a parser in `server/libs/parsers/src/<service>-web.ts`, registered in `index.ts` and in `ACCOUNT_FORMATS`, a version in `versions.ts`, a sniffer in `server/src/ingest/format-detection.ts`, labels in `server/src/source-labels.ts` and `web/src/lib/source-labels.ts`.
5. **Fixture**: a synthetic conversation in `contracts/fixtures/<service>-web/<yyyy-mm>/session-1/input/conversation.json`, listed in `handwritten` in `contracts/scripts/generate-fixtures.mjs`, its expected output reviewed, and the parser's entries in `server/test/parsers.test.ts` and `parser-fidelity.test.ts`. Never real conversations, names, emails or tokens.
6. **Announce** the new source id in `#memoar` before merging: it is an addition to the contract's fixture corpus.

## Candidates

Ranked for work and coding use first. Feasibility is from public information. None has been checked against a live account.

| Service | Web history | Approach | Notes |
| --- | --- | --- | --- |
| Gemini (gemini.google.com) | Yes | `batchexecute` RPCs (`MaZiqc` to list chats, `hNvQHb` to read one) posted with the page's `SNlM0e` token | Implemented, unverified (`gemini.rs`, `gemini-web`). A form script reads the token in the page and appends it to the body. Answers are positional arrays, and the parser will break silently when Google reorders them. Each conversation's pages are stored together with the list's title and stamp. Google may refuse sign-in in an embedded web view. No attachments. |
| Microsoft 365 Copilot Chat (m365.cloud.microsoft) | Yes, kept in the user's Exchange mailbox | Substrate `m365Copilot/GetChats` and `GetConversation` with the Sydney token the app keeps encrypted in page storage | Implemented, unverified (`m365copilot.rs`, `m365copilot-web`). Work and school accounts only. Personal accounts need another `x-scenario`. The documented route, Microsoft Graph's Copilot interaction export, needs admin consent, so it is for an organization's admin. Conditional access may require a compliant device. No attachments. |
| Microsoft Copilot (copilot.microsoft.com) | Yes | `/c/api/conversations` and `/c/api/conversations/<id>/history` with the page's MSAL `ChatAI` token | Implemented, unverified (`copilot.rs`, `copilot-web`). One public source reports the host now redirects to copilot.com, whose history API differs. No attachments. |
| Meta AI (meta.ai) | Yes | GraphQL with the page's tokens | Consumer, below work tools. |
| Meta Muse (muse.ai) | Unknown | Not checked: whether its web app lists past conversations needs a signed-in US account. Chats held only in WhatsApp are out of scope. | Consumer, US only. |
