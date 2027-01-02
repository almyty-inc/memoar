# Changelog

Memoar has one product version for the CLI, the desktop app, the npm launcher,
the server and the web app. Every production rollout is a tagged version listed
here. The contract has its own version in `contracts/VERSION`. See
`docs/releasing.md` for the rules.

## 0.7.1 (2027-01-02)

### Search
- Lexical and semantic hits are fused by rank without holding the lexical top five ahead, so the semantic side can lift the right session onto the first page.
- When the rarest query terms match no passage, search tries the next rarest ones.
- The reranker is gte-multilingual (Apache-2.0). It reorders the top ten, fused with the first stage by rank. Depth, threads, pair length and budget are configurable with `MEMOAR_RERANK_DEPTH`, `MEMOAR_RERANK_THREADS`, `MEMOAR_RERANK_MAX_TOKENS` and `MEMOAR_RERANK_BUDGET_MS`.
- Prometheus metrics for each search stage and for how many pairs the reranker scored.

### Browser extension
- New extension for Chrome, Chromium browsers and Firefox that syncs ChatGPT and Claude web chats with the same Rust sync engine as Desktop, compiled to WebAssembly. Each service is off until switched on.
- A pause or disconnect is checked again before every upload, also after a credential renewal.

### Desktop and sync
- A Desktop pause and a paused or disconnected chat account hold uploads at the HTTP boundary: before every request, every rate-limit retry, the full-text fallback after a refused append, and after a token renewal. Workspace and memory uploads are held too. A hold costs no retry attempt.
- A disconnected chat account's unsent queue rows are discarded.
- Queued files are keyed by one path spelling, so Windows no longer queues and uploads the same file twice.

## 0.7.0 (2027-01-01)

### Search
- Passages are ranked with BM25, weighted by how rare each term is across the archive, in every language and script. Questions in full sentences no longer lose to filler words.
- A search hit quotes its best matching passage, not the start of the session. MCP search results are leaner, with short summaries.
- An optional multilingual cross-encoder reorders the leading hits within a fixed time budget. It is off unless `MEMOAR_RERANKER` is set.

### Recall
- The ingest worker judges passages as decisions, constraints, known failures and preferences, and marks older candidates superseded by newer ones. Candidates store references to passages, not text.
- Recall scopes escalate from the workspace to related projects to the whole archive, each with its own stricter threshold and budget share. Sessions without a project start at the archive tier.
- `GET /recall/candidates`, recall events and feedback are served behind the account's `recall.enabled` setting, which is off by default. `GET /capabilities` reports `recall`.

### Traceable learnings
- Every note and summary records the turns it was written from. Existing notes get the span of their turn, block or session on upgrade.
- A memory fact, a search hit on a note and a note in a session open the session at the cited turns, highlighted and in focus. Sessions accept `?turns=3-5` in their address.
- `save_note` takes `turnStart` and `turnEnd`. `get_excerpt` returns the stored text of each turn unchanged.
- Search note hits carry `turnStart` and `turnEnd`. When a note matches, pack quotes the turns it cites next to the note and reports `noteId` and `noteKind`.
- `GET /capabilities` reports `notes.sourceSpans`.

### Commit linkage
- `memoar commits` links captured Claude Code and Codex sessions to the git commits they produced, as Agent Trace 0.1.0 records. It also reads Agent Trace notes and checkpoint metadata already in a repository. Git is only read, except for notes in repositories that set `memoar.traceNotes`.
- `memoar commits --upload` sends the links to an archive that reports `ingest.commitLinks`. Only commit ids, repository-relative paths, line numbers, times and review URLs leave the machine.
- The session page lists its commits with files, turns and pull requests, and opens other sessions behind the same commit.
- Search for a commit id or a pull request URL to find the sessions behind it. MCP adds `sessions_for_commit`. New API: `POST /ingest/commit-links`, `GET /sessions/{id}/commits`, `GET /commit-links`.

### Desktop and sync
- The desktop app lists local and account sources in one place and has simpler archive settings.
- Source opt-outs also hold back uploads that were already queued.

## 0.6.1 (2027-01-01)

### Desktop and sync
- The desktop app uses Memoar’s light and dark colors, wordmark and provider initials.
- Switch between Overview, Accounts and Settings without leaving the current window. Select a chat account on Overview to inspect its files.
- On macOS, Memoar opens in a compact window and remembers its size and position. New login items start in the menu bar.
- The desktop app refreshes upload counts during long syncs. The CLI reports a desktop pause separately from an idle sync.
- Upload eligible queued chats, attachments and sessions before scanning local history. Skip folders that cannot contain a matching session.

## 0.6.0 (2027-01-01)

### Search
- Search ranks and quotes sessions by the passage that matches, anywhere in a session, not only its start.
- Passages are indexed for every language and script: CJK and Thai as character bigrams, code identifiers split, spelling fallback.
- Semantic search runs in process with the multilingual potion-multilingual-128M model. EmbeddingGemma, Arctic Embed M v2 and a reranker are available as options.
- The lexical search uses its full-text index under row-level security.
- Approval review sessions are searched like every other session again.

### Archive and upload
- Growing transcripts upload as zstd appends when the server supports it.
- Uploads stream into storage. The artifact limit is 1 GiB, and large Claude Code and Codex transcripts parse as they stream.
- Queued revisions that a later synced revision superseded are dropped.
- The timeline stores its list numbers at save time and loads in under a second.

### Chat accounts
- New opt-in account sync for Gemini, Microsoft Copilot, Microsoft 365 Copilot, Perplexity, Grok, Le Chat, DeepSeek, Qwen, Kimi and Z.ai. Each is marked unverified until checked against a real account.
- Attachments from ChatGPT and Claude are fetched and archived, including Claude files-API blobs. Archived attachments can be downloaded, the rest are labeled Not archived.
- Each chat account has its own sync lock, so one import no longer stalls another account's sign-in.
- Disconnect deletes the account's stored web session.

### Desktop and web
- Coding sessions can carry optional private files visible only to their owner.
- Sessions, search, memory and settings work from phones to large displays.
- Desktop sync is simpler and shows attachment progress.

### Contract
- Additive, contract version stays 0.5.3: zstd and append uploads, attachment files and their download endpoint, the stored_attachment status, private session files. Clients find the new features through `/capabilities`.

### Versioning
- One product version everywhere, checked by `scripts/release/check-versions.mjs --all` on every local CI run.
- `/health` reports the product version and the commit it was built from.
- Release tags also name the container images by version.

## 0.5.5 (2026-12-28)

- Upload throttling for large sessions that change often, the eleven new coding-agent sources (opt-in) and CI fixes.
