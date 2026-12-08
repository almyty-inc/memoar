# Reprocessing stored artifacts

`reprocess` parses artifacts the archive already holds, with the parser the
deployed image carries. Raw bytes are never changed. Each run replaces the
turns of the sessions it touches, so a run over the same selection twice
leaves the archive as the first run left it.

## Running it

Run it as a one-off Kubernetes Job from the worker image, with memory of its
own. It uses the same database and object store as the worker. Do not run a
real selection with `kubectl exec` inside the live worker: the run then shares
the worker container's 2Gi limit, and on production a reprocess run got the
worker OOM-killed. `kubectl exec` is fine for `--dry-run` and for a single
`--sha256`.

```sh
kubectl -n <namespace> exec deploy/<prefix>-worker -- node dist/reprocess.js \
  --tenant <tenantId> --user <userId> --machine <machineId> [selection] --dry-run
```

### As a Job, derived from the worker Deployment

`kubectl create job --from=` only takes a CronJob, so the Job is built from the
worker Deployment's pod spec. That copies its image, `env`, `envFrom`, volumes
and service account exactly, whatever the infra repo puts there. Probes and
ports are dropped, and the container gets its own resources and command. This
needs `jq`.

```sh
NS=<namespace>
PREFIX=<prefix>                     # the release prefix, as in <prefix>-worker
JOB=$PREFIX-reprocess-$(date +%Y%m%d%H%M%S)
ARGS='["--tenant","<tenantId>","--user","<userId>","--machine","<machineId>","--rescan-secrets","--progress"]'

kubectl -n $NS get deploy/$PREFIX-worker -o json | jq --arg job "$JOB" --argjson args "$ARGS" '{
  apiVersion: "batch/v1", kind: "Job",
  metadata: {name: $job, labels: {app: "memoar-reprocess"}},
  spec: {backoffLimit: 0, ttlSecondsAfterFinished: 604800, template: {
    metadata: {labels: {app: "memoar-reprocess"}},
    spec: (.spec.template.spec | .restartPolicy = "Never" | .containers = [.containers[0]
      | .name = "reprocess"
      | .command = ["node", "--max-old-space-size=3072", "--expose-gc", "dist/reprocess.js"]
      | .args = $args
      | .resources = {requests: {cpu: "250m", memory: "1Gi"}, limits: {memory: "4Gi"}}
      | del(.livenessProbe, .readinessProbe, .startupProbe, .ports)])}}}' \
  | kubectl -n $NS apply -f -

kubectl -n $NS logs -f job/$JOB                       # progress, then the JSON report
kubectl -n $NS wait --for=condition=complete --timeout=24h job/$JOB
```

`--progress` prints one line per artifact to stderr, with the process RSS.
`kubectl logs` interleaves stderr with the report on stdout, so drop the flag
when the report goes to `jq`.

### As a Job, from a template

When the worker's env is known, a manifest does the same. The worker reads
its configuration from the ConfigMap `memoar-config` and its credentials from
the Secret `memoar-secrets`. Check that against the Deployment first, since the
infra repo is the source of truth:

```sh
kubectl -n <namespace> get deploy/<prefix>-worker \
  -o jsonpath='{.spec.template.spec.containers[0].image}{"\n"}{.spec.template.spec.containers[0].envFrom}{"\n"}{.spec.template.spec.containers[0].env}{"\n"}'
```

Copy every `env` entry the worker has, including each `valueFrom`, into the
template below.

```yaml
apiVersion: batch/v1
kind: Job
metadata:
  name: <prefix>-reprocess-<yyyymmddhhmm>
  namespace: <namespace>
  labels: {app: memoar-reprocess}
spec:
  backoffLimit: 0                 # a failed run is read and rerun by hand
  ttlSecondsAfterFinished: 604800 # keeps the pod log for a week
  template:
    metadata:
      labels: {app: memoar-reprocess}
    spec:
      restartPolicy: Never
      containers:
        - name: reprocess
          image: <the worker image, digest or tag>
          command: ["node", "--max-old-space-size=3072", "--expose-gc", "dist/reprocess.js"]
          args: ["--tenant", "<tenantId>", "--user", "<userId>", "--machine", "<machineId>", "--rescan-secrets"]
          envFrom:
            - configMapRef: {name: memoar-config}
            - secretRef: {name: memoar-secrets}
          env:
            # The worker's own env entries, for example:
            # - name: DATABASE_PASSWORD
            #   valueFrom: {secretKeyRef: {name: memoar-secrets, key: <key>}}
          resources:
            requests: {cpu: 250m, memory: 1Gi}
            limits: {memory: 4Gi}
```

```sh
kubectl apply -f reprocess-job.yaml
kubectl -n <namespace> logs -f job/<prefix>-reprocess-<yyyymmddhhmm> > reprocess-<machineId>.json
```

### Memory

The run parses one artifact at a time and keeps only the digest, the status
and the session ids of each. It reads the artifact list and the session map
once, and only the digests outlive the selection. The peak is set by the
largest artifact: its bytes, the parsed sessions and the rows being written.

- Set `--max-old-space-size` to about three quarters of the container's memory
  limit, in MiB: `3072` for `4Gi`. The bytes of the artifact are a `Buffer`,
  outside the old space, and need the remaining quarter.
- `--expose-gc` lets the run collect after every artifact, so the heap returns
  to its baseline between artifacts and the `rss` that `--progress` prints
  says what one artifact costs.
- A run that is OOM-killed reports nothing. Look at the `bySource` bytes of the
  dry run and the last `--progress` line, raise the limit and the old-space
  size together, and run the selection again. Artifacts the first run already
  parsed come out the same.

| Flag | Meaning |
| --- | --- |
| `--tenant` | The account. Required. |
| `--user` | The user the parse acts for. Defaults to the tenant id. |
| `--machine` | The machine that uploaded the bytes. Required, or `--no-machine` to act as an upload. |
| `--sha256 <hash>` | One artifact. |
| `--status <status>` | Only artifacts in this status, for example `stored`. |
| `--merged-sessions` | Only artifacts linked to a session that more than one file writes to. |
| `--stale-parser` | Only `parsed` artifacts whose sessions an older parser wrote, the newest capture of each session, and with `--machine` only sessions that machine captured. |
| `--placeholder-titles` | Only `parsed` artifacts whose sessions still carry the placeholder title `<source> imported session`, the newest capture of each session, with the same machine rule. A re-parse names each one after the first prompt a person typed. |
| `--rescan-secrets` | The newest `parsed` capture of every session, with the same machine rule. A parse scans the bytes again, so this recomputes the scanner's redaction findings after the secret catalogue changes. |
| `--dry-run` | Print the selection and parse nothing. |
| `--progress` | Print one line per artifact to stderr: its position, digest, status and the process RSS. |

The `kubectl exec` commands in the repairs below show the arguments. For any
run that parses more than one artifact, pass the same arguments to a Job as
described above.

The selection is processed oldest capture first. Without a selection flag the
run covers every artifact in the account.

The machine matters. A session records the machine that captured it, and a
format with no session id of its own is identified by machine and path. Runs
before this flag existed acted as the upload placeholder machine
(`uuidV5("<tenantId>:uploads")`), and every session they touched says it came
from there.

Find the machine with a read-only query:

```sql
SELECT source->>'machineId' AS machine, count(*)
  FROM sessions WHERE "tenantId" = '<tenantId>'
 GROUP BY 1;
```

An artifact does not record its machine. In an account with several machines,
run `--sha256` per artifact with the machine that uploaded it.

## Repair: subagent transcripts merged into their parent session

Claude Code subagent transcripts name their parent's session id, and parsers
before `claude-code:v1:0.4.0` filed them under the parent's session. The file
parsed last replaced the turns of all the others. The bytes are all held, so a
re-parse with the fixed parser recovers every transcript.

1. Deploy an image that contains `claude-code:v1:0.4.0` to the api and the worker.
2. List what the repair will parse:

   ```sh
   kubectl -n memoar-dev exec deploy/dev-worker -- node dist/reprocess.js \
     --tenant <tenantId> --user <userId> --machine <machineId> --merged-sessions --dry-run
   ```

   On dev on 2026-11-25 this was 163 artifacts, 847 MB, behind 9 sessions.
3. Run the same command without `--dry-run`.
4. Check that no session is written by two files any more. This must return no rows:

   ```sql
   SELECT a."sessionId", count(DISTINCT r."sourcePath")
     FROM artifact_sessions a JOIN raw_artifacts r ON r.id = a."artifactId"
    WHERE r."sourcePath" IS NOT NULL
    GROUP BY 1 HAVING count(DISTINCT r."sourcePath") > 1;
   ```

A second run selects nothing, because the subagent artifacts are now linked to
sessions of their own.

The parent session keeps its id, so links, collections and shares that name it
still work. Each subagent gets a new session whose `ext.claudeCode` names the
parent's native session id and the agent id. Scanner redaction masks are
recomputed. Masks placed by a person are kept.

## Repair: redaction findings from an older secret catalogue

The secret scanner runs when an artifact is parsed, and its findings are
stored as `redaction_mask` annotations. A catalogue change does not touch
findings already stored. The catalogue that added value checks (types,
environment references, placeholders and dev connection strings are no
longer findings) left production with 9,246 credential and 3,875 connection
string findings across 321 sessions, nearly all of them false.

`--rescan-secrets` parses the newest capture of every session again. The
pipeline replaces the scanner's findings and sets `redactionStatus` from the
new scan. Masks a person placed are kept. Sessions whose status changes from
`findings` to `clear` lose any completed redaction review, because the review
digest covers the status, so their owner reviews again before the next share.

1. Deploy an image with the new catalogue to the api and the worker.
2. List the tenants, owners and machines with the query in the section on
   older parsers below.
3. For each, a dry run, then the run:

   ```sh
   kubectl -n <namespace> exec deploy/<release>-worker -- node dist/reprocess.js \
     --tenant <tenantId> --user <userId> --machine <machineId> --rescan-secrets --dry-run \
     | jq '{selected, bySource}'
   kubectl -n <namespace> exec deploy/<release>-worker -- node dist/reprocess.js \
     --tenant <tenantId> --user <userId> --machine <machineId> --rescan-secrets \
     > rescan-<machineId>.json
   ```

   Sessions from uploads carry the upload placeholder machine. Run those with
   `--no-machine`.
4. Compare the counts. Read-only:

   ```sql
   SELECT value->>'kind' AS kind, count(*)
     FROM annotations WHERE kind = 'redaction_mask' AND value->>'origin' = 'secret-scanner'
    GROUP BY 1 ORDER BY 2 DESC;
   ```

## Repair: artifacts stored and never parsed

An upload is parsed when its manifest arrives, and since this change also by a
settle job the upload queues itself, which runs after `MEMOAR_SETTLE_DELAY_MS`
(15 minutes by default) and parses the artifact if it is still `stored`.
Artifacts uploaded before the change, or whose settle job was lost with Redis,
are found and parsed with:

```sh
kubectl -n memoar-dev exec deploy/dev-worker -- node dist/reprocess.js \
  --tenant <tenantId> --user <userId> --machine <machineId> --status stored --dry-run
```

Only artifacts older than a pass in flight belong in this run. A sync uploads up
to 256 artifacts before it sends their manifest, so `stored` artifacts captured
in the last few minutes are waiting for it and need nothing.

## Repair: sessions an older parser wrote

Parsers before the versions in `server/libs/parsers/src/versions.ts` dropped
tool output, thinking text, redacted and encrypted reasoning, images and
documents, and the system, compaction and summary records around them. The
raw bytes hold all of it, so a re-parse with the current parsers recovers it.

Each session records the parser that wrote it in its native provenance entry,
as `<source>:<format>:<semver>`. `--stale-parser` selects the `parsed`
artifacts whose sessions carry an older semver for their source, or `pending`,
or none. Of those it takes only the newest capture of each session, because an
older capture of a file that has grown since is parsed and then discarded by
the pipeline. With `--machine` it takes only sessions that machine captured,
since a re-parse files its sessions under the machine the run acts for.

Block ids of message content do not change, so redaction masks a person placed
stay anchored. Blocks that are new (tool output that was empty, Claude Code
system and attachment lines) get ids in a range of their own.

1. Deploy an image with these parsers to the api and the worker. If the
   artifact cleanup in `docs/artifact-cleanup.md` is due, run it first: its
   re-parses then already use the new parsers and drop out of this selection.
2. List the tenants, owners and machines behind the sessions, with the parser
   that wrote them. Read-only:

   ```sql
   SELECT s."tenantId", s.visibility->>'ownerId' AS "userId", s.source->>'machineId' AS machine,
          p->>'parserVersion' AS parser, count(*)
     FROM sessions s, jsonb_array_elements(s.provenance) p
    WHERE p->>'kind' = 'native'
    GROUP BY 1, 2, 3, 4
    ORDER BY 1, 3, 4;
   ```

3. For each tenant, user and machine in that list, a dry run, then the run:

   ```sh
   NS=memoar-dev
   kubectl -n $NS exec deploy/dev-worker -- node dist/reprocess.js \
     --tenant <tenantId> --user <userId> --machine <machineId> --stale-parser --dry-run \
     | jq '{selected, bySource}'
   kubectl -n $NS exec deploy/dev-worker -- node dist/reprocess.js \
     --tenant <tenantId> --user <userId> --machine <machineId> --stale-parser \
     > reprocess-<machineId>.json
   jq '[.results[] | .status] | group_by(.) | map({(.[0]): length}) | add' reprocess-<machineId>.json
   ```

   Sessions from uploads (ChatGPT and CASS exports, and anything an earlier
   reprocess filed without a machine) carry the upload placeholder machine,
   `uuidV5("<tenantId>:uploads")`. Run those with `--no-machine`. With
   `--stale-parser` that selects only sessions already under the placeholder,
   so it never moves a real machine's session onto it.

4. Run the query in step 2 again. Every row should carry the current version
   for its source. A second `--stale-parser --dry-run` selects nothing, except
   sessions whose newest capture failed to parse, which `--status failed`
   lists.
5. Check that the content is back. On dev, 2026-11-25, before the re-parse:

   ```sql
   SELECT kind, count(*), count(*) FILTER (WHERE coalesce(text, '') <> '' OR data IS NOT NULL) AS with_content
     FROM content_blocks WHERE kind IN ('tool_result', 'thinking', 'attachment') GROUP BY 1;
   ```

   | Kind | Rows | With text, before |
   | --- | ---: | ---: |
   | `tool_result` | 45,703 | 7,274 |
   | `thinking` | 20,209 | 1,043 |
   | `attachment` | 374 | 0 |

   After the run nearly every row should have content. What stays empty is a
   tool result that was empty in the transcript.

## Repair: capture dates, compacted conversations and sub-agents (2026-12-07)

Sessions were dated with the time their file was captured, so the list
filed a July session under the day it was uploaded. Migration
`SessionActivityDates1700000025000` dates every archived session by its
turns when the api starts, with no re-parse. Claude Code `summary` lines had
no timestamp and were dated with the capture, which also made durations read
as months. The migration ignores those turns, and claude-code `0.7.0` dates
them from their neighbours.

claude-code `0.7.0` also records which conversation a transcript continues
or was started by, and codex `0.7.0` marks sub-agent rollouts such as the
approval reviewer ("Codex approval review") with the conversation they
reviewed. The list then shows each conversation once, under its latest part,
and files sub-agents under their parent. Claude Code subagent transcripts
already carry their parent and are grouped without a re-parse.

Run the steps of "Repair: sessions an older parser wrote" above, with
`--stale-parser`, for each machine. That selects every Claude Code and Codex
session. Sessions named by the carried-over summary ("This session is being
continued from a previous conversation…") are also selected by
`--placeholder-titles`.
