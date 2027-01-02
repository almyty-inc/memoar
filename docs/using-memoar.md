# Using Memoar

[Create a hosted archive](https://app.memoar.dev/signup) or
[run your own](getting-started.md). Follow the [installation guide](install.md)
to connect your first computer.

## The ideas

**Session** — a conversation from a coding agent or chat account, parsed into a shape that
is the same whichever tool wrote it: turns, and within them blocks (text,
thinking, tool call, tool result, diff, artifact). Branches are kept, so a
conversation that forked still reads as one.

**Raw artifact** — the bytes Memoar received after any local masking, stored
under their hash. Everything else is derived from it. This is why a parser fix can be
replayed over sessions captured months ago.

**Machine** — one computer with an agent signed in. Sessions carry the machine
they came from. Each one holds its own API key, scoped to capture and named
after the machine, so losing a laptop means revoking one credential rather than
your account.

**Source** — one tool's native store on one machine (`~/.claude/projects`,
`~/.codex/sessions`, a Cursor `state.vscdb`). Enabled per machine.

## Screens

### Timeline — `/timeline`

Everything, newest first, grouped by day. Filter by source, workspace or time
range; the counts are the server's, not this page's. Older days load as you
reach them. Sessions have their own addresses, so any row can be linked.

### Search — `/search`

Hybrid retrieval across every agent and machine at once: lexical and semantic
results fused by reciprocal rank, so an exact string and a description of the
same thing both find it. Facets on the left narrow by source, workspace and
date. `⌘K` from anywhere.

**Pack preview** turns a result set into a budgeted, cited evidence pack — the
thing you hand to an agent instead of a whole transcript.

### A session — `/sessions/:id`

The transcript, with thinking hidden until asked for, tool calls and their
results collapsed, and diffs rendered as diffs. Beside it: turn and token
counts, the provenance hash, the parser version, and the machine it came from.

From here:

- **Share** — after a redaction review (below), mint a viewer or importer link.
- **Export** — the canonical session, or Markdown.
- **Convert** — write a native bundle for another agent.
- **Pack preview** — a cited pack scoped to this session.

### Private files in coding sessions

The desktop overview counts session logs and databases. One database may hold
several sessions. That count excludes separately stored documents and outputs.

In the web app, open **Settings → Coding files**. Choose a coding agent, enable
**Attachments**, **Generated files**, or both, and set a size limit. Each agent
starts with both options off. Preferences apply to your account in this browser.

Open **Private files** in a coding session. Pick a category and select files
from your device. Check the names and sizes, then choose **Upload selected**.
Suggested names come from loaded messages. The picker sends the current copy
without masking, so review the contents before uploading. The app never opens
a path from a conversation on its own.

Only the signed-in owner can download or remove these copies. Sharing,
exporting or transferring a session leaves them out. Disabling a category
preserves existing copies. Deleting the session also removes its private files.

### Collections — `/collections`

Group sessions around a project or a question, with notes that persist beside
them. A session can be in several.

### Agent memory — `/memory`

The standing instructions your agents read before they do anything —
`CLAUDE.md`, `AGENTS.md`, `.goosehints` and the rest — captured with their
revisions, so you can see what changed and when. Collected by the same sync.

### Machines & sources — `/machines`

Which machines are reporting, what each has discovered, when it last synced, and
how many sessions came from it. Sources can be switched off per machine.

### Sharing — `/sharing`

Every link you have minted, its permission and expiry, and any transfers.
Revoking blocks future access; copies already imported keep their provenance.

### Import — `/import`

One archive file at a time, for machines you no longer have and for exports.
Same raw-first path as the agent.

### Settings — `/settings`

- **API keys & MCP** — keys for the CLI and automation, and the remote MCP
  endpoint with ready-made commands for Claude Code and Codex. Secrets are shown
  once; the archive stores a salted hash and the visible prefix.
- **Redaction** — the rules applied when preparing a session to leave the
  archive.
- **Retention** — how long raw artifacts are kept.
- **Distillation** — summarisation settings.

## The terminal: `memoar tui`

`memoar tui` is the archive in a terminal, for SSH sessions and for people who
live there. It needs `memoar login` first and works on macOS, Linux and Windows.

- The session list is on the left, grouped by day. The selected session's
  transcript is on the right and follows the selection. Below 96 columns the
  two take turns.
- `j`/`k` or the arrows move, `Enter` or `l` reads the transcript, `Esc` or `q`
  goes back, and `q` on the list quits. `t` shows or hides thinking.
- `/` searches the archive. `:` or `Ctrl-P` opens the command palette, which
  fuzzy matches the loaded sessions and every action.
- `c` converts the session for Claude Code, Codex or Antigravity CLI and writes
  it on this machine, the same as `memoar convert --here`. It never writes over
  a file that differs, and it shows the command that resumes the session.
- `e` writes the canonical export to `memoar-<id>.json` in the directory the TUI
  was started from, and never over an existing file. `y` copies the session id.
- `s` shows the capture status `memoar status` reports. The background service
  is optional, and its absence is shown as advice, not as a fault.
- Code blocks are highlighted, file edits are drawn as diffs, and shell commands
  show their first lines of output. The mouse wheel scrolls the pane under it.
- Without a connection it shows the last session list it saw and every
  transcript read in the same run. `MEMOAR_TUI_ASCII=1` draws borders and
  markers in plain ASCII for a console font without them.
- Each session carries its agent's colour, and focus is almyty blue. It uses
  truecolor when `COLORTERM` says the terminal has it (and in Windows
  Terminal), the nearest of 256 colours when `TERM` does, else 16. It assumes
  a dark background unless `COLORFGBG` says the background is light.

It refuses `--json` and a pipe. Scripts use `search`, `view` and `convert`.

## Things worth knowing

### Capture runs only while something runs it

Nothing reaches the archive unless a sync runs on the machine. A
The service is optional. Without it, sessions are captured whenever you run
`memoar sync`. `memoar sync --watch` started in a terminal stops when the
terminal closes. To keep capture running without a terminal, install the
service:

```sh
memoar service install
```

It starts at login, restarts after a crash or a lost network, and stops for
good only when retrying cannot help: the machine was removed from the archive,
its key was revoked, or you signed out. [install.md](install.md#keep-capture-running-in-the-background)
has the details for each platform.

`memoar status` and `memoar doctor` lead with `backgroundCapture`, which is one
of these:

| State | Meaning |
|---|---|
| `running` | A watch holds the queue, or the service is up. |
| `retrying` | Running, and waiting out an error such as a lost network. |
| `stale` | Artifacts have waited more than 24 hours and nothing has uploaded in that time. |
| `stopped` | The service is installed and not running, or the last watch ended on a refusal. The reason is in `summary`. |
| `not_running` | No service is installed and no sync is running. Capture happens when you run `memoar sync`. |

`stale` and `stopped` are not `ok`. `not_running` is `ok`, because the service is optional. In a terminal, `status` and `doctor` also print
`background capture stopped:` and the reason as the last lines on stderr.
`memoar service logs` shows what the service last did.

### A first sync takes the last 30 days

A machine can hold years of sessions. The first sync captures the ones
changed in the 30 days before it and reports how many older ones it left out,
with their size. `memoar sync --plan` shows the same counts per source and per
project before anything is uploaded. To take older sessions, run
`memoar sync --since all` once, or `memoar policy --since all` to keep taking
them. Throwaway workspaces can be left out by path:

```sh
memoar policy --exclude '/private/tmp/**' --exclude '**/.claude/worktrees/**'
```

Capture does not copy sessions into the data directory. It records where each
one is and its hash, and reads it at upload. It also keeps free space on the
data directory's volume and captures nothing new below that floor, while still
uploading what is queued. `memoar status` reports the floor and the free space
as `disk`, and the policy in force as `capturePolicy`. The desktop application
shows both. [install.md](install.md#a-machine-with-a-large-session-store) has
the settings and the exit code.

### Sharing a session

Sessions start private. Before creating a share link, review the preview,
mask sensitive text and complete the review. [Sharing and conversion](sharing-and-convert.md)
explains what a recipient can read and what happens when you revoke a link.

If you enable automatic team sharing for a machine, new eligible sessions
from that machine can become visible to your team without individual review.

### Converting to another agent

Memoar writes native bundles for Claude Code, Codex and Antigravity CLI. The
conversion report lists every exact mapping, every degraded block and anything
unavailable — it does not claim a fidelity it did not achieve.

The bundle is materialized on your machine by the agent:

```sh
memoar listen            # subscribe to this machine's command channel
```

Each command is acknowledged only after its bundle is written, so an interrupted
materialization is replayed rather than lost. When a target is too brittle to
resume natively, Memoar produces an injection prelude from a cited pack instead,
and says so.

### Reading the archive from an agent

The MCP endpoint gives an agent search, excerpt and pack tools over your
archive, in that order — retrieval discipline is built into the tool surface, so
an agent works from citations rather than pulling whole sessions. Setup commands
are in **Settings → API keys & MCP**; the details are in [mcp.md](mcp.md).

## Account recovery

Change a known password in Settings. If you forget it, contact your archive
operator. There is no self-service email reset. Operators can follow the
[password reset guide](password-reset.md).
