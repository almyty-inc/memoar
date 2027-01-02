# Getting started

[Create a hosted archive](https://app.memoar.dev/signup) and follow the
[installation guide](install.md) to connect a computer. To run your own
archive, follow the steps below.

Memoar looks for [supported session formats](sources.md) on your computer.
Choose what to sync before uploading. You can also connect
[chat accounts](account-sync.md) or import an export.

## 1. Run the archive locally

For a local development stack, install Git, Node.js, npm, Make and Docker
with Compose. Run these commands from a new checkout.

```sh
git clone https://github.com/almyty-inc/memoar.git
cd memoar
cp .env.example .env
npm install
make contracts-generate
docker compose -f deploy/docker-compose.dev.yml up --build
```

That starts Postgres, Redis, an S3-compatible object store, the API, the ingest
worker and the web app. When it settles:

- web app at <http://localhost:5173>
- API health at <http://localhost:4000/health>
- object storage at <http://localhost:59000>, with its console at
  <http://localhost:59001/rustfs/console/>

The object store is [RustFS](https://github.com/rustfs/rustfs), and only for
this local stack. A deployed instance uses its own S3 provider, configured
through the `S3_*` variables in `.env.example`. Set `MEMOAR_S3_PORT` and
`MEMOAR_S3_CONSOLE_PORT` to move its ports. The older `MEMOAR_MINIO_PORT` and
`MEMOAR_MINIO_CONSOLE_PORT` still work.

A stack first started with MinIO keeps its raw objects in the `minio-data`
volume, which nothing mounts now. RustFS starts from a new, empty `s3-data`
volume rather than on files MinIO wrote. To keep those objects, run the old
MinIO image against that volume, if you still have it locally, and copy the
`memoar-raw` bucket across with any S3 client before you remove the volume.

`.env` sets `MEMOAR_BOOTSTRAP_EMAIL` and `MEMOAR_BOOTSTRAP_PASSWORD`. That
account is created once, on first start, and never overwritten afterwards —
changing your password is not undone by the next restart. Sign in with it.

The archive starts empty. It holds what you capture and nothing else: there is
no sample data, and there never will be.

For a real deployment — Kubernetes, TLS, backups, migrations — see
[install.md](install.md) and [backup.md](backup.md).

## 2. Get the capture agent

```sh
npx memoar --version
```

That downloads the binary for your platform from this repository's releases,
verifies it against the SHA-256 published beside it, and caches it. A binary
whose digest does not match is refused and nothing is installed.

Every command below works the same with `npx memoar …` in front of it.

<details>
<summary>Building it yourself instead</summary>

You need Rust stable.

```sh
cargo build --release --manifest-path agent/Cargo.toml
```

The binary lands at `agent/target/release/memoar`. Put it on your `PATH`, and
`npx` will prefer it if you set `MEMOAR_PREFER_LOCAL=1`.

</details>

## 3. Sign the machine in

```sh
npx memoar login --endpoint http://localhost:4000/v1
```

`login` opens the web app's **/device** page in your browser and prints a code.
Sign in there if you are not already, check that the code matches the one in
the terminal, and approve. The terminal finishes on its own and prints who it
signed in as. Pass `--no-browser` to print the address without opening it,
which is what you want over SSH. The archive's `WEB_ORIGIN` decides which web
app the page belongs to.

To sign in with a password instead, pass `--email`. The password is asked for
when `--password` is left out:

```sh
npx memoar login --endpoint http://localhost:4000/v1 --email you@example.com
```

This registers the computer as a **machine** and stores an API key scoped to
what the agent does — capture, upload, keep its machine record current, read
back what it archived. It is deliberately less than your browser session holds:
no sharing, no minting further credentials, no MCP. It is written to
`credentials.json` with mode `0600`, separately from the rest of the config, and
it does not expire, so `sync --watch` keeps running rather than dying with a
browser token after an hour. Revoke it per computer in **Settings → API keys**.

To keep the password out of your shell history and the process list, pass
`--password -` and pipe it in, or set `MEMOAR_PASSWORD`. Or pass `--token` with
an API key created in **Settings → API keys**.

Signing in again on the same computer revokes the key the previous `login`
stored, so each computer holds one live key.

## 4. See what is on this machine

```sh
npx memoar sources list
```

Every source the agent recognises on this operating system, with the paths it
will read. Nothing has been uploaded yet — this only looks.

```sh
npx memoar doctor
```

Reports what is configured, what was detected, and anything that will stop a
sync from working.

## 5. Capture

Review the sources, exclusions and [masking settings](#keeping-things-out-of-the-archive)
before uploading. The first CLI sync defaults to sessions changed in the last
30 days. Run `npx memoar sync --plan` to preview the selection. To include
older sessions once, run `npx memoar sync --since all`.

```sh
npx memoar sync              # walk every enabled source once
npx memoar sync --watch      # and keep following them as they grow
```

`--watch` re-reads files as your agents append to them, so a session you are in
the middle of stays current in the archive.

Memoar hashes and uploads the capture after any local masking. The archive
stores the uploaded bytes and parses them into searchable sessions. A parser
fix can reprocess the stored capture without a new upload.

Sessions appear on the timeline as they land.

### Keeping things out of the archive

Redaction is opt-in and applied on your machine, before anything is hashed or
uploaded:

```sh
npx memoar login --endpoint … --redact-secrets --redact-email-addresses --redact-home-paths
```

Disable a whole source in **Machines & sources** if you would rather it were
never read.

## 6. Import an archive instead

For sessions from a machine you no longer have, or a ChatGPT export, use
**Import** in the web app. It takes one file at a time: a Claude Code JSONL, a
Codex rollout, a Cursor database, a ChatGPT export ZIP, a Memoar bundle. Same
raw-first path as the agent — the bytes are preserved and then parsed.

## Adding a second machine

Run `npx memoar login` there against the same archive, then `npx memoar sync`. The archive is
shared through the service. Do not copy the local queue between machines; each
one keeps its own.

## Signing a machine out

```sh
npx memoar logout
```

This revokes the API key `login` stored on this computer and deletes
`credentials.json`. The key revokes itself, which the archive allows without any
other scope. `config.json` stays, so a later `login` is recognised as the same
computer rather than registered as another. Add `--deregister` to remove the
machine from the account as well, which also revokes its machine tokens.

Two cases still need your password, given as `--email you@example.com
--password -`: a key stored by an agent older than the one that records the
key's id, and an archive older than the release that lets a key revoke itself.
Without the password, `logout` signs the computer out locally in both cases and
reports that the key is live on the archive, with its name, for you to revoke in
**Settings → API keys**. A key you created by hand and passed to `login --token`
is never revoked by `logout`, because it may be in use elsewhere.

A machine deregistered from the web app stops syncing at the next cycle:
`sync --watch` exits with `MEMOAR_MACHINE_RETIRED` and says to run
`memoar login`, which registers the computer again. What was queued locally is
kept and uploads after that.

## What next

[Using Memoar](using-memoar.md) — what each screen is for, and what the
archive can do once there is something in it.
