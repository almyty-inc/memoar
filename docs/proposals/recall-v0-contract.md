# Recall v0 contract proposal

Recall adds four things to the contract: an annotation kind `candidate`, a `RecallEvent` record, a `recall` settings block and a feedback endpoint. All four are additive. `contracts/VERSION` stays at 0.5.3, and clients find out what a deployment supports from `GET /capabilities`, as they do for `ingest.zstd` and `ingest.append`.

Status: proposal. Nothing here is in `contracts/` yet. It needs an acknowledgement in `#memoar` first. The slice 1 server code stores candidates in its own table and serves nothing over HTTP or MCP until the proposal is acknowledged.

## 1. Annotation kind `candidate`

A candidate is a span of a past session that a local decision model judged worth surfacing again. It cites the verbatim span. It never carries a rewrite, a paraphrase or a summary of it. The server writes candidates. Clients never write them.

`canonical.schema.json`, `$defs`:

```json
"AnnotationKind": { "enum": ["tag", "collection", "pin", "note", "summary", "redaction_mask", "candidate"] },
"RecallCandidateRole": { "enum": ["fact", "decision", "constraint", "preference"] },
"RecallOutcome": { "enum": ["worked", "failed", "abandoned", "open"] },
"RecallSpan": {
  "type": "object",
  "additionalProperties": false,
  "required": ["sessionId", "turnStart", "turnEnd", "spanHash"],
  "properties": {
    "sessionId": { "$ref": "#/$defs/Uuid" },
    "turnStart": { "type": "integer", "minimum": 0 },
    "turnEnd": { "type": "integer", "minimum": 0 },
    "passageOrdinal": { "type": "integer", "minimum": 1 },
    "spanHash": { "type": "string", "minLength": 1 }
  }
},
"RecallCandidateValue": {
  "type": "object",
  "additionalProperties": false,
  "required": ["span", "role", "outcome", "changingFacts", "score", "mechanism", "modelRevision", "promptHash",
               "workspace", "branch", "files", "writtenAt", "stale", "staleBy"],
  "properties": {
    "span": { "$ref": "#/$defs/RecallSpan" },
    "role": { "$ref": "#/$defs/RecallCandidateRole" },
    "outcome": { "$ref": "#/$defs/RecallOutcome" },
    "changingFacts": { "type": "boolean" },
    "score": { "type": "number", "minimum": 0, "maximum": 1 },
    "mechanism": { "type": "string", "enum": ["local-encoder", "embedding-threshold", "logit-readout", "remote", "rules"] },
    "modelRevision": { "type": "string", "minLength": 1 },
    "promptHash": { "type": "string", "minLength": 1 },
    "workspace": { "type": "string", "minLength": 1 },
    "branch": { "type": ["string", "null"] },
    "files": { "type": "array", "maxItems": 32, "items": { "type": "string", "maxLength": 300 } },
    "writtenAt": { "type": "string", "format": "date-time" },
    "stale": { "type": "boolean" },
    "staleBy": { "oneOf": [{ "$ref": "#/$defs/Uuid" }, { "type": "null" }] }
  }
}
```

An `Annotation` of kind `candidate` carries a `RecallCandidateValue` as `value`. `turnId` names the turn at `span.turnStart` where the server knows it.

Field meanings:

- `span` cites the passage the candidate was judged on: session, turn range, passage ordinal and the passage content hash. `get_excerpt` with the same turn range returns the original text.
- `role`, `outcome` and `changingFacts` are the answers to the typed ingest questions. Spans judged as nothing worth keeping are not candidates and are never served.
- `score` is the decider's score for the role answer. It is not a probability. Nothing calls it "confidence" until a per-workspace calibrator fitted on feedback reaches ECE <= 0.10 on held-out feedback.
- `mechanism`, `modelRevision` and `promptHash` identify the decider. A judgment is unique per (span, modelRevision, promptHash), so a new model or a new question set judges every span again.
- `workspace`, `branch`, `files` and `writtenAt` say where and when the span was written. `files` are the paths the span mentions, at most 32.
- `stale` is set when a newer candidate of the same role in the same workspace replaces or contradicts this one. `staleBy` names that candidate. Only the annotation changes. The captured turns never do.

Rules for the existing endpoints:

- `GET /annotations` leaves candidates out unless the request asks for `kind=candidate`. A session can hold thousands of them.
- `POST /annotations` and MCP `add_annotation` refuse `kind: candidate` with 422.
- Only sessions with `redactionStatus: clear` have candidates. A session that gains scanner findings loses its candidates.
- Candidates of a team-visible session are visible to the team only where the tenant opted in with `recall.teamScope`.

New endpoint for the local index (slice 2 uses it):

```yaml
/recall/candidates:
  get:
    operationId: listRecallCandidates
    description: >-
      Candidates of one workspace for the machine's local index, newest first,
      each with the verbatim text of the passage it cites. Scope archive:read.
    parameters:
      - { name: workspace, in: query, required: true, schema: { type: string, minLength: 1 } }
      - { name: cursor, in: query, schema: { type: string } }
      - { name: limit, in: query, schema: { type: integer, minimum: 1, maximum: 500, default: 200 } }
      - { name: includeStale, in: query, schema: { type: boolean, default: false } }
    responses:
      '200':
        content:
          application/json:
            schema:
              type: object
              required: [items]
              properties:
                items:
                  type: array
                  items:
                    type: object
                    required: [annotation, text]
                    properties:
                      annotation: { $ref: '#/components/schemas/Annotation' }
                      text: { type: string, description: Verbatim passage text. Never a rewrite. }
                nextCursor: { type: [string, 'null'] }
```

## 2. `RecallEvent`

One record per prompt the hook saw, fired or not. The cue never leaves the machine. Only its hash does.

```yaml
RecallEvent:
  type: object
  required: [id, machineId, agent, workspace, cueHash, fired, decider, items, injectedTokens, latencyMs, createdAt]
  properties:
    id: { $ref: '#/components/schemas/Uuid' }
    machineId: { $ref: '#/components/schemas/Uuid' }
    agent: { type: string, maxLength: 100, description: Capture tool name, as in Session.source.tool. }
    workspace: { type: string }
    branch: { type: [string, 'null'] }
    cueHash: { type: string, pattern: '^[0-9a-f]{64}$', description: sha256 of the cue. The cue itself is never sent. }
    fired: { type: boolean }
    abstain:
      type: [string, 'null']
      enum: [nothing_relevant, secret_shaped_prompt, budget_exhausted, disabled, error, null]
    decider:
      type: object
      required: [mechanism, modelRevision, promptHash]
      properties:
        mechanism: { type: string }
        modelRevision: { type: string }
        promptHash: { type: string }
    items:
      type: array
      maxItems: 32
      items:
        type: object
        required: [candidateId, role, score, injected, tokens]
        properties:
          candidateId: { $ref: '#/components/schemas/Uuid' }
          role: { type: string }
          score: { type: number, minimum: 0, maximum: 1 }
          injected: { type: boolean }
          tokens: { type: integer, minimum: 0 }
    injectedTokens: { type: integer, minimum: 0 }
    latencyMs: { type: integer, minimum: 0 }
    cache:
      type: [object, 'null']
      description: Prompt-cache usage of the turn, where the agent reports it.
      properties:
        readTokens: { type: integer, minimum: 0 }
        writeTokens: { type: integer, minimum: 0 }
    feedback: { type: [string, 'null'], enum: [useful, not_relevant, null] }
    createdAt: { type: string, format: date-time }
```

Endpoints:

- `POST /recall/events` takes a `RecallEvent` without `id`, `feedback` and `createdAt`. Scope `ingest:write`, so a machine credential can post. Returns 201 with the stored event.
- `GET /recall/events` lists events newest first. Query `workspace`, `fired`, `cursor`, `limit` (at most 200). Scope `archive:read`.

## 3. Settings block `recall`

`TenantSettings` gains an optional `recall` block. `PUT /settings` accepts it in part, like `redaction` and `retention`.

```yaml
RecallSettings:
  type: object
  properties:
    enabled: { type: boolean, default: false }
    decider: { type: string, enum: [local-encoder, embedding-threshold, logit-readout, remote], default: local-encoder }
    budgetTokens: { type: integer, minimum: 50, maximum: 2000, default: 350 }
    minScore: { type: number, minimum: 0, maximum: 1, default: 0.5 }
    teamScope: { type: boolean, default: false, description: Candidates of team-visible sessions reach the team. }
    overrides:
      type: array
      maxItems: 100
      description: Per machine or per workspace. The most specific match wins.
      items:
        type: object
        properties:
          machineId: { $ref: '#/components/schemas/Uuid' }
          workspace: { type: string }
          enabled: { type: boolean }
          budgetTokens: { type: integer, minimum: 50, maximum: 2000 }
          minScore: { type: number, minimum: 0, maximum: 1 }
```

## 4. Feedback endpoint

```yaml
/recall/events/{eventId}/feedback:
  post:
    operationId: postRecallFeedback
    description: >-
      Says whether a recall was useful. The last answer wins. This is the
      signal the per-workspace calibrator is fitted on. Scope archive:write.
    requestBody:
      required: true
      content:
        application/json:
          schema:
            type: object
            required: [verdict]
            properties:
              verdict: { type: string, enum: [useful, not_relevant] }
              candidateId: { $ref: '#/components/schemas/Uuid', description: One item of the event, or the whole event when absent. }
    responses:
      '204': { description: Recorded }
      '404': { description: No such event in this tenant }
```

## 5. Capabilities

`GET /capabilities` gains:

```json
"recall": { "candidates": true, "events": false, "feedback": false, "deciders": ["local-encoder"] }
```

`candidates` is true when the ingest worker has a decider configured. `events` and `feedback` stay false until slice 2 serves them. A client that finds no `recall` key treats every flag as false.

## What slice 1 ships before the acknowledgement

- Migration `RecallCandidates1700000037000` adds `recall_candidates` with forced row-level security, like every tenant table. Rows judged `none` are kept there so a growing transcript is not judged again on every upload. They are bookkeeping and would never be served.
- The ingest worker and `reprocess` run the candidate pass after a session's passages are saved, when `MEMOAR_RECALL_DECIDER` names a decider. It is off by default.
- The supersession pass sets `stale` and `staleBy` pairwise within a bounded window of the same workspace.
- Nothing is served over HTTP or MCP, and `/capabilities` does not change, until this proposal is acknowledged. Mapping a `recall_candidates` row to a `RecallCandidateValue` is a field-for-field rename.

Server configuration, all optional:

| Variable | Meaning |
|---|---|
| `MEMOAR_RECALL_DECIDER` | `disabled` (default), `local-encoder`, `embedding-threshold` (the baseline) or `rules` (tests only) |
| `MEMOAR_RECALL_MODEL` | A pinned model id from the local model catalogue. A cross encoder answers the typed questions pairwise, an embedder by comparing vectors. |
| `MEMOAR_RECALL_MODEL_DIR` | The operator-provided model directory. There is no default and nothing is downloaded. Every file is checked against its pinned digest. |
| `MEMOAR_RECALL_MOST_SPANS` | The most spans one ingest judges, default 500. The next upload or a reprocess judges the rest. |

## Design notes

- Selection follows decision-aware context selection (arXiv 2606.08151): the injected text is chosen by typed judgments about what the agent is about to do, not by how much a span looks like the prompt. Similarity alone is the baseline to beat, `EmbeddingThresholdDecider`.
- Select, don't condense. A candidate is a pointer to verbatim turns. The pack in slice 2 carries verbatim spans or verbatim lines with their citation.
- Deciders are named by mechanism: `LocalEncoderDecider`, `EmbeddingThresholdDecider`, `LogitReadoutDecider`, `RemoteDecider`, and `RulesDecider` for tests.
- Candidates are neutral. No session is left out or ranked down by its kind, source or content. Only the secret scanner's findings keep a session out.
