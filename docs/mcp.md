# MCP setup

Memoar serves Streamable HTTP at `/mcp` — outside the `/v1` API prefix, so the
endpoint is `https://<memoar-host>/mcp`. Create an API key with:

- `mcp:use` — connect, and read. Search, excerpts, packs, sessions,
  annotations, collections, machines, share links and the instruction files all
  work on this scope alone. This is the only scope a read-only agent needs.
- `archive:write` — additionally lets the client curate: `save_note`,
  `add_annotation`, `create_collection`, `add_session_to_collection`,
  `remove_session_from_collection`. Leave it off for a read-only agent.
- `archive:read` — only if the client should also reach the REST API directly.
  It is not needed for MCP.

## Scopes

Each tool costs `mcp:use` plus whatever the HTTP route it wraps costs, with one
stated exception: **holding `mcp:use` satisfies `archive:read` on this surface,
because reading this archive is what the scope is for.** Nothing implies
`archive:write`, here or anywhere.

`mcp:use` used to be the whole gate on *every* tool, writes included. The scope
is inferred for any path containing `/mcp`, so one scope stood in for every
scope the archive has. A key holding `mcp:use` alone was refused
`POST /v1/annotations` with a 403 and wrote the same annotation through
`add_annotation` without complaint — the same credential, the same write, two
different answers depending on which door it used. That is what closed.

| Tool | Scopes | The route it is priced against |
| --- | --- | --- |
| `search_sessions` | `mcp:use`, `archive:read` | `GET /v1/search` |
| `list_sessions` | `mcp:use`, `archive:read` | `GET /v1/sessions` |
| `get_excerpt` | `mcp:use`, `archive:read` | `GET /v1/sessions/{id}` |
| `get_session` | `mcp:use`, `archive:read` | `GET /v1/sessions/{id}` |
| `pack` | `mcp:use`, `archive:read` | `POST /v1/pack` |
| `get_memory` | `mcp:use`, `archive:read` | `POST /v1/pack` |
| `list_machines` | `mcp:use`, `archive:read` | `GET /v1/machines` |
| `list_annotations` | `mcp:use`, `archive:read` | `GET /v1/annotations` |
| `save_note` | `mcp:use`, `archive:write` | `POST /v1/annotations` |
| `add_annotation` | `mcp:use`, `archive:write` | `POST /v1/annotations` |
| `list_collections` | `mcp:use`, `archive:read` | `GET /v1/collections` |
| `create_collection` | `mcp:use`, `archive:write` | `POST /v1/collections` |
| `list_collection_sessions` | `mcp:use`, `archive:read` | `GET /v1/collections/{id}/sessions` |
| `add_session_to_collection` | `mcp:use`, `archive:write` | `PUT /v1/collections/{id}/sessions/{id}` |
| `remove_session_from_collection` | `mcp:use`, `archive:write` | `DELETE /v1/collections/{id}/sessions/{id}` |
| `list_share_links` | `mcp:use`, `archive:read` | `GET /v1/sharing/links` |
| `list_transfers` | `mcp:use`, `archive:read` | `GET /v1/sharing/transfers` |
| `export_project_memory` | `mcp:use`, `archive:read` | `POST /v1/distillation/projects/export` |
| `list_memory_documents` | `mcp:use`, `archive:read` | `GET /v1/memory` |
| `get_memory_document` | `mcp:use`, `archive:read` | `GET /v1/memory/{id}` |
| `sessions_for_commit` | `mcp:use`, `archive:read` | `GET /v1/commit-links` |

The table lives in `server/src/mcp/tool-scopes.ts`, and
`server/test/mcp-scope-parity.test.ts` checks every row against the guard's own
route inference — a tool added later and gated on less than the endpoint it
wraps fails there rather than shipping. The `archive:read` rows are the ones
`mcp:use` already satisfies; the allowance is stated once, in
`IMPLIED_BY_MCP_USE`, and a test refuses it tool by tool if it is ever widened
to cover a write.

A refusal arrives as a tool error, not as a status code, so it says what is
missing and that retrying will not help:

```
missing_scope: The add_annotation tool requires mcp:use and archive:write; this
credential is missing archive:write. Do not retry: the call will be refused
again until the credential is replaced by one holding that scope.
```

`POST /v1/pack`, `POST /v1/distillation/projects/export` and `GET /v1/machines`
were themselves priced as writes — the first two because of their verb, the
third because everything under `/machines` was priced by registering one. All
three read and store nothing, so they now ask `archive:read`. This widens what
an `archive:read` key may do over HTTP by those three routes; it does not widen
what any key may write anywhere.

### What this changes for keys that already exist

**Nothing breaks for reads.** A key holding `mcp:use` alone — the key this page
has told people to create for as long as the endpoint has existed — keeps every
read tool, unchanged. No migration, no window, nothing to re-issue.

**The five write tools now require `archive:write`.** A key without it is
refused them with `missing_scope`, naming the scope. That is the whole of the
behaviour change, and it takes away nothing the credential held anywhere else:
the same key was already refused `POST /v1/annotations` and `POST /v1/collections`
over HTTP. A client that genuinely curates needs a replacement key carrying
`archive:write`, created in **Settings → Keys** — scopes are fixed at creation
and cannot be widened afterwards.

**A key already holding `archive:write` is unaffected**, on either surface. So
is the web app, whose sign-in holds every scope in this table.

**Bearer tokens minted by the handshake follow the key they came from.** A token
in flight when this ships carries `mcp:use` alone: it keeps reading, and is
refused the five writes. The next handshake mints one carrying the key's real
scopes, and the response's `scopes` field says which those are.

## Authentication

The endpoint accepts an API key in the `X-Memoar-Key` header. A client that
cannot send a custom header exchanges the key for a short-lived bearer token
carrying `mcp:use` plus whichever archive scopes the key itself already holds —
never more, so the exchange can only ever narrow:

```sh
curl -s -X POST https://<memoar-host>/v1/mcp/auth/handshake \
  -H "x-memoar-key: $MEMOAR_API_KEY" \
  -H 'content-type: application/json' \
  -d '{"clientName":"codex","protocolVersion":"2025-06-18"}'
```

The response carries `accessToken`, `expiresAt` and `scopes` along with the
endpoint and tool list. `scopes` is what the token actually got: `["mcp:use"]`
reads the archive, and is the signal that the key needs `archive:write` on it
before the client can curate — available at handshake time rather than at the
first refused write.

The token expires in an hour and opens MCP only: whatever it carries, a token
of this type is accepted at `/mcp` and refused everywhere else, so a token given
to another program through an environment variable cannot read the archive over
REST.

The token records the key it came from, and is refused the moment that key is
revoked — `DELETE /v1/auth/api-keys/{id}` ends every MCP session minted from
that key without touching the account's other keys. This is checked on every
request, not at issue: a token is worth exactly what the credential behind it
is still worth.

It is also minted with its own token type rather than as a browser session, so
what a token is comes from the token rather than from the shape of its scope
list. Tokens issued by an older build — which said `browser` and carried
`mcp:use` alone — keep working until they expire, within the hour, and are
checked the way that build checked them: against the account holding any
unrevoked API key, rather than against one key.

## Arguments

Tool arguments arrive inside a JSON-RPC body, so the global validation pipe that
guards every HTTP body never sees them. Every tool validates its arguments
against a class-validator DTO instead (`server/src/mcp/arguments.ts`), with the
same settings the HTTP surface uses: unknown fields are **refused**, nothing is
implicitly converted, and every bound is stated. A `limit` of `"10"` is a
malformed argument, not the number ten; an extra field is an error, not
something to ignore. A refusal comes back as `invalid_arguments:<fields>`
followed by the constraint each field failed — "sessionId must be a UUID",
rather than only the name of the field, which left a model nothing to correct
and nothing to do but send the same call again.

Every tool also bounds its own response. An agent calling one spends its context
on the answer, so page sizes, character budgets and revision counts all have
ceilings, and a result that was cut says so with `truncated`. `search_sessions`
ranks and does not page: it reports `limit`, `returned` and `truncated`, and
carries no `nextCursor`, because a null cursor beside a capped ranking is an
assertion that there is nothing further — which is exactly what a caller must
not be told.

## Finding things

| Tool | What it answers |
| --- | --- |
| `search_sessions` | Rank sessions by relevance to a query. Optional `agent`, `workspace`, `from`, `to`. Start here. |
| `list_sessions` | Enumerate sessions newest-first *without* a query, filtered by `agent`, `workspace`, `machineId`, `model` or date range, paged with `cursor`. |
| `get_excerpt` | One bounded turn span of one session. Prefer over `pack` when a single session answers the question. The `turnEnd` it returns is the last turn whose text fit in `maxChars`, not the one asked for; a span selecting no turn is an `empty_turn_span` error naming the session's turn count, never a blank excerpt. |
| `pack` | Cited evidence across sessions under an explicit token budget, with evidence age and redaction status kept structured. |
| `get_memory` | `pack` with conservative defaults for a topic. Packs *sessions*; see `list_memory_documents` for the instruction files. |
| `get_session` | Last resort: one chunk of a whole session. Continue with `nextCursor`, keep `chunkSize` small. |
| `sessions_for_commit` | The sessions that produced a commit (`commit`, 7 to 40 hex characters) or the commits of a pull request (`pr`), with files, line ranges and the turn range of each link. |
| `list_machines` | The machines capturing for this account, with platform, last-seen time and per-source session counts. Resolves a `machineId` for the filters above. |

## Curating

| Tool | What it does |
| --- | --- |
| `list_annotations` | Read the notes, tags, pins and summaries on a session, or across the account, newest first — over MCP the first page is usually the only page, and the oldest fifty are not what an agent reading back its own work is asking for. Bodies over `maxValueChars` come back as `{valueTruncated, valuePreview}` rather than as broken JSON. |
| `save_note` | Write a durable markdown note linked to a source session. |
| `add_annotation` | Write a `tag`, `pin`, `note` or `summary`, optionally against one turn or block. The tool stamps `value.source = "mcp"`; a caller cannot claim to be something else. |
| `list_collections` | The curated collections in this account. |
| `create_collection` | Create one, optionally scoped to a team the caller belongs to. |
| `list_collection_sessions` | The sessions in one collection, as summaries. |
| `add_session_to_collection` / `remove_session_from_collection` | Change what a collection lists. Membership is not visibility: who may read a session is `session.visibility`, which no MCP tool touches. |

## Instruction files and project memory

`list_memory_documents` lists the captured CLAUDE.md, AGENTS.md, GEMINI.md and
.goosehints files, filtered by `machineId`, `scope`, `workspacePath` or a
`pathPattern` glob over the file name or full path, and paged with `limit` and
`offset`. `get_memory_document` reads one of them: its current text, bounded by
`maxChars`, and its revision history newest first, bounded by `maxRevisions`.

These are the files themselves. `get_memory`, despite the name, packs *sessions*
for a topic and has nothing to do with them.

`export_project_memory` renders the notes already distilled for one workspace as
CLAUDE.md- or AGENTS.md-style markdown, each note cited to its source session
and turn span, bounded by `maxChars`. It reads existing notes; it does not run
distillation. It gathers those notes from the 100 most recent sessions of the
workspace — `DistillationService.exportProjectMemory` reads a fixed page and has
no cursor — so on a long-lived workspace this is recent project memory rather
than all of it, and the tool's description says so rather than leaving a caller
to assume completeness.

## Seeing what is shared

`list_share_links` and `list_transfers` are read-only. They answer "is any of
this already exposed, and to whom" before an agent quotes a session or advises
on one. Neither returns a usable secret: the token for a share link exists only
in the response to `POST /sharing/links`, and `listLinks` has never carried it.

## What MCP deliberately does not do

The boundary below is a decision, not an oversight. Each of these is reachable
over the HTTP API and in the web app, and each is absent here on purpose.

**Nothing changes who can see a session.** `create_share_link`,
`update_session_visibility`, `request_transfer`, `accept_transfer` and
`import_share` are all absent. Sharing is gated on a completed redaction review
(`SharingService.requireCurrentReview`) whose whole point is that a *person*
looked at the transcript and decided what to mask. An agent minting a public
link would be deciding, unattended and irreversibly, that a transcript full of
someone's code, paths and tool output is safe for the internet. `import_share`
and `accept_transfer` are the same decision pointing inwards: they copy a
session of unknown provenance into this account, where the search and pack
tools will later quote it back as evidence.

**Revoking is absent too, and that is not symmetry for its own sake.**
`SharingService.revoke` writes `status: "revoked"` and there is no path back to
`active`. An agent that decided a link looked risky would cut off a colleague
mid-review with no undo, which is a small harm but a permanent one.

**`complete_redaction_review` is absent because it is the assertion itself.**
The review record is what unlocks link creation and visibility widening, and it
is built from the `redaction_mask` annotations on the session — which is why
`add_annotation` refuses that kind. A tool that could write the masks and
complete the review could manufacture the evidence of a human review that never
happened.

**Nothing deletes.** `DELETE /sessions/{id}`, `DELETE /memory/{id}` and
`DELETE /annotations/{id}` have no tools. Sessions and instruction files are the
archive's reason to exist. Annotations are smaller but no safer: deletion has
no undo, and the correction an agent actually needs ("that earlier note was
wrong") is a new annotation rather than a silent overwrite of someone else's.
Editing is absent for the same reason. Every annotation names its `author`,
which the server fills from the credential: a note written over MCP is by an
`agent`, named after the OAuth connected app, the handshake's `clientName`, or
the API key sent to `/mcp`. `list_annotations` returns it, `null` for notes
written before authors were recorded.

**Nothing mints, reveals or spends.** `POST /auth/api-keys`,
`DELETE /auth/api-keys/{id}` and `POST /auth/machine-token` are credential
operations; the agent already holds exactly the credential it was given.
`GET`/`PUT /distillation/settings` hold a sealed BYOK provider key and a monthly
budget, and `POST /distillation/sessions/{id}` spends real money against that
budget on a third-party model. Reading notes that have already been distilled is
free and is what `export_project_memory` does.

**Nothing changes tenant or machine configuration.** `PUT /settings` sets the
redaction and retention policy for the whole account — including a retention
sweep that deletes sessions. `POST`/`PATCH /machines` register a machine and set
its `sourceSettings`, which decide what a developer's laptop captures in the
first place. `POST /convert/{id}/materialize` queues a command that writes files
onto that laptop through the capture agent. Team membership
(`PUT`/`DELETE /teams/{id}/members`) widens who can read team-scoped sessions.

**Browser and operator mechanics are not applicable.** OAuth start and callback,
login, register, `GET /auth/me`, `GET /health`, `GET /metrics`, `GET /errors`,
`GET /openapi.json`, the raw-artifact upload protocol (`PUT /ingest/artifacts`,
`POST /ingest/manifests`, `POST /ingest/delta`), the machine command SSE stream
and its acks, `GET /sessions/{id}/export` (a file download; `get_session` reads
the same content in bounded chunks) and `GET /convert/{id}/download` (a signed
URL an MCP client cannot consume) are all shaped for a browser or for the
capture agent's own credential, not for a tool call.

## Local stdio server

On a computer where `memoar login` has run, `memoar mcp` serves the same tools
over stdio. It reads newline-delimited JSON-RPC on standard input, sends each
message to `https://<memoar-host>/mcp` with the stored API key in
`X-Memoar-Key`, and writes the archive's answers to standard output. The
archive answers every request on its own, so the proxy keeps no session state
beyond repeating the negotiated `MCP-Protocol-Version` header. A JSON body and
an event stream are both relayed. When the archive cannot be reached, each
request in the message gets a JSON-RPC error carrying the reason, and
diagnostics go to standard error.

This is the zero-configuration path: an agent that prefers stdio, or that
cannot send a custom header, starts `memoar mcp` and needs nothing else.
`memoar integrate <agent>` writes that entry into the agent's config. See
[agent-integration.md](agent-integration.md).

`memoar login` asks for `mcp:use` alongside the capture scopes so that this key
opens `/mcp`. A key minted by an older `memoar login` lacks it, and the proxy
answers with an error saying to run `memoar login` again.

`memoar mcp tools` and `memoar mcp call <tool> '<json>'` reach the same tools
from a shell, for an agent that has the skill but no MCP client.

The proxy forwards bytes and does not model the protocol, so it is a small
JSON-RPC relay rather than a dependency on an MCP SDK. The official Rust SDK
(`rmcp`) is built on an async runtime and generated schemas, and the CLI's
HTTP client is blocking. Pulling both in to relay messages unchanged would add
a large dependency tree to the half of memoar that runs on other people's
machines.

## Claude Code

```sh
memoar integrate claude-code
```

Or, against the HTTP endpoint with a key of its own:

```sh
claude mcp add --transport http memoar https://<memoar-host>/mcp \
  --header "X-Memoar-Key: $MEMOAR_API_KEY"
```

## Codex

`memoar integrate codex` registers the stdio server in
`$CODEX_HOME/config.toml`, which needs no token at all.

Over HTTP, Codex takes a bearer token from an environment variable and no
custom header, so use the handshake above:

```sh
export MEMOAR_MCP_TOKEN=...   # accessToken from the handshake
codex mcp add memoar --url https://<memoar-host>/mcp \
  --bearer-token-env-var MEMOAR_MCP_TOKEN
```

## Other clients

Any client that launches local servers can run `memoar mcp`.
`memoar integrate` lists the agents whose config it writes. Any client that can
send `X-Memoar-Key` uses the key directly; any client that
can send a bearer token uses the handshake. Both paths are exercised by
`server/test/mcp-handshake.test.ts`, and what a revoked key does to a token
minted from it by `server/test/browser-token-revocation.test.ts`.

## Safety

Tool results include evidence age and redaction status. Clients must not display
masked content. Use `freshnessPolicy: strict` when a decision depends on
versions, services, prices, or other changing facts.

Every tool reaches data through the same tenant-scoped service the HTTP surface
uses; none of them writes a query against an entity directly.
`server/test/mcp-parity.test.ts` seeds a second account holding data of the same
shape — the same workspace path, the same machine id, the same collection name —
so a tool that ever read outside its tenant would fail there as a collision.
