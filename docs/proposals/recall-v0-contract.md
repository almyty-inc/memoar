# Recall v0 contract

Recall adds an annotation kind `candidate`, a `RecallEvent` record, a `recall` settings block with scope tiers, and a feedback endpoint. All of it is additive. `contracts/VERSION` stays at 0.5.3, and clients find out what a deployment supports from `GET /capabilities`.

Status: acknowledged in `#memoar` (Frane, 2027-01-01), scope amendment included. The schemas live in `contracts/source/canonical.model.json` and `contracts/openapi.yaml`. This document explains them. Where the two disagree, the contract files win.

## 1. Annotation kind `candidate`

A candidate is a span of a past session that a local decision model judged worth surfacing again. It cites the verbatim span and never carries a rewrite, a paraphrase or a summary of it. The server writes candidates and clients never do.

Canonical additions: `AnnotationKind` gains `candidate`, plus `RecallCandidateRole` (fact, decision, constraint, preference), `RecallOutcome` (worked, failed, abandoned, open), `RecallScopeTier` (workspace, related, archive), `RecallSpan` and `RecallCandidateValue`.

`RecallCandidateValue` fields:

- `span` cites the passage the candidate was judged on: session, turn range, passage ordinal and passage content hash. `get_excerpt` over the same turn range returns the original text.
- `role`, `outcome` and `changingFacts` answer the typed ingest questions. Spans judged as nothing worth keeping are bookkeeping and are never served.
- `score` is the decider's score for the role answer. It is not a probability, and nothing calls it "confidence" until a per-workspace calibrator fitted on feedback reaches ECE <= 0.10 on held-out feedback.
- `mechanism`, `modelRevision` and `promptHash` identify the decider. A judgment is unique per (span, modelRevision, promptHash), so a new model or question set judges every span again.
- `workspace`, `repoKey`, `branch`, `files` and `writtenAt` say where and when the span was written. `repoKey` is what the related tier compares, null without a workspace.
- `stale` and `staleBy` are set when a newer candidate of the same role replaces or contradicts this one. Only the annotation changes.

Rules:

- Candidates are served only by `GET /recall/candidates`. `GET /annotations` never lists them, and `POST /annotations` and MCP `add_annotation` do not accept the kind.
- Only sessions with `redactionStatus: clear` have candidates. A session that gains scanner findings loses its candidates.
- Sessions without a workspace (web chats, imports) get candidates like any other. The archive tier reaches them.
- Candidates of team-visible sessions reach the team only where the tenant set `recall.teamScope`.

## 2. Scope tiers

Three tiers, narrowest first:

| Tier | Reaches |
|---|---|
| `workspace` | candidates written in the same workspace path |
| `related` | the same repository: the same normalized git remote (ssh and https forms match), or, without a remote, the same checkout root with a trailing `worktrees/<name>` folder removed |
| `archive` | every candidate of the tenant, sessions without a workspace included |

Collections and tags are not used for `related` yet: nothing ties them to a workspace today. The tier keeps its name so they can join it later without a contract change.

Selection tries the narrowest allowed tier first. Each tier has its own `minScore`, which must not decrease as the scope widens, and its own share of the token budget, renormalized over the tiers a prompt may try. Selection widens to the next tier only while the current tier left its share unused with nothing more above its threshold. Unused budget carries over. A prompt from a session without a workspace starts at `archive`.

## 3. Settings block `recall`

`TenantSettings` gains `recall` (`RecallSettings`). `PUT /settings` accepts `RecallSettingsUpdate`: omitted fields keep their values, `scope` merges field by field, `overrides` replaces the list.

- `enabled`: false by default. While false, the recall endpoints answer 403 `recall_disabled`.
- `decider`, `budgetTokens` (default 350), `teamScope` (default false).
- `scope`: `max` (default `archive`), `escalate` (default true), `requestMax` (default `archive`), `minScoreByTier` (defaults 0.5, 0.6, 0.7) and `budgetShareByTier` (defaults 0.5, 0.3, 0.2).
- `overrides`: per machine, per workspace or both, at most 100. Each may set `enabled`, `budgetTokens` and any part of `scope`. The most specific match wins.

A tenant that sets `scope.max` to `workspace` gets no automatic recall for web chats, which start at `archive`.

## 4. Candidates endpoint

`GET /recall/candidates?workspace=&scope=&cursor=&limit=&includeStale=` returns candidates newest first, each with its verbatim passage text and the tier it came from. `scope` is an explicit request for a wider tier, capped by `scope.requestMax`. Without it, the server uses the tenant's `scope.max`. The response names the scope it granted. This is the per-request escalation path that `memoar recall check` and MCP will use, and the marker in the injected block names the tier that fired and how to widen it.

## 5. `RecallEvent`

One record per prompt the hook saw, fired or not. The cue never leaves the machine, only its sha256. Fields: `machineId`, `agent`, `workspace`, `branch`, `cueHash`, `fired`, `abstain`, `firedTier`, `triedTiers`, `requestedScope`, `decider`, `items` (candidateId, role, score, injected, tokens, tier), `injectedTokens`, `latencyMs`, `cache` (read and write tokens where the agent reports them), `feedback`, `feedbackCandidateId`, `createdAt`.

- `POST /recall/events`, scope `ingest:write`, so a machine credential can post.
- `GET /recall/events?workspace=&fired=&cursor=&limit=`, scope `archive:read`.

## 6. Feedback endpoint

`POST /recall/events/{eventId}/feedback` with `{ verdict: useful | not_relevant, candidateId? }` answers 204. The last answer wins. It is the signal the calibrator is fitted on.

## 7. Capabilities

`GET /capabilities` gains `recall: { candidates, events, feedback, scopes, deciders }`. `candidates` is true when the ingest worker has a decider configured. A client that finds no `recall` key treats every flag as false.

## Server configuration

| Variable | Meaning |
|---|---|
| `MEMOAR_RECALL_DECIDER` | `disabled` (default), `local-encoder`, `embedding-threshold` (the baseline) or `rules` (tests only) |
| `MEMOAR_RECALL_MODEL` | A pinned model id from the local model catalogue. A cross encoder answers the typed questions pairwise, an embedder by comparing vectors. |
| `MEMOAR_RECALL_MODEL_DIR` | The operator-provided model directory. There is no default and nothing is downloaded. Every file is checked against its pinned digest. |
| `MEMOAR_RECALL_MOST_SPANS` | The most spans one ingest judges, default 500. The next upload or a reprocess judges the rest. |

Storage: migration `RecallCandidates1700000038000` adds `recall_candidates` and `recall_events` and the `recall` column of `account_settings`, with forced row-level security on both tables.

## Amendment: scope tiers (diff against the posted proposal)

1. New canonical enum `RecallScopeTier`: `workspace`, `related`, `archive`. `RecallCandidateValue` gains `repoKey` (string or null).
2. `RecallSettings` drops the top-level `minScore` and gains `scope`: `max`, `escalate`, `requestMax`, `minScoreByTier`, `budgetShareByTier`. Defaults: max `archive`, escalate true, requestMax `archive`, minScore 0.5 / 0.6 / 0.7, shares 0.5 / 0.3 / 0.2. Overrides carry `scope` as a partial instead of `minScore`.
3. `GET /recall/candidates` gains `scope` (the tier asked for, capped by `requestMax`). Each item gains `tier`, and the response gains `scope` (the tier granted).
4. `RecallEvent` gains `firedTier`, `triedTiers` and `requestedScope`, and each item gains `tier`. It also gains `feedbackCandidateId`, so per-item feedback is kept.
5. Sessions without a workspace now get candidates. Their supersession runs within the archive tier, in the same bounded window.
6. `GET /annotations` never lists candidates. The `kind=candidate` query parameter from the posted proposal is dropped: candidates are served only by `GET /recall/candidates`.
7. Capabilities `recall` gains `scopes`.
8. The migration is renumbered to `1700000038000`.

## Design notes

- Selection follows decision-aware context selection (arXiv 2606.08151): the injected text is chosen by typed judgments about what the agent is about to do, not by how much a span looks like the prompt. Similarity alone is the baseline to beat, `EmbeddingThresholdDecider`.
- Select, don't condense. A candidate points at verbatim turns, and the pack carries verbatim spans or verbatim lines with their citation.
- Deciders are named by mechanism: `LocalEncoderDecider`, `EmbeddingThresholdDecider`, `LogitReadoutDecider`, `RemoteDecider`, and `RulesDecider` for tests.
- Candidates are neutral. No session is left out or ranked down by its kind, source or content. Only the secret scanner's findings keep a session out, and the scope tiers decide how far a prompt reaches, not which sessions count.
