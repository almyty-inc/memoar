#!/usr/bin/env bash
# Tests the desktop application: its Rust tests, then its window headless with
# `nsh test` against the stand-in archive (examples/stub_archive.rs).
#
#   agent/scripts/test-desktop.sh [--junit <file>]
#
# The app is pointed at scratch directories through the variables the CLI also
# reads, so neither run touches a real ~/.config/memoar. Runs on macOS, Linux
# and Windows (Git Bash, as GitHub's runners provide).
set -euo pipefail

. "$(dirname -- "$0")/desktop-nsh.sh"
ensure_nsh

# Capture keeps free space on the data directory's volume, and how much a CI
# runner has is not this test's to decide. Nothing here writes more than a few
# kilobytes.
export MEMOAR_MIN_FREE_BYTES=0

# The address App.test.tsx signs in to.
stub_address=127.0.0.1:47613
target_dir=${CARGO_TARGET_DIR:-"$desktop_dir/target"}

cd "$desktop_dir"
cargo test --locked --all-targets
cargo build --locked --example stub_archive

scratch=$(mktemp -d "${TMPDIR:-/tmp}/memoar-desktop-test.XXXXXX")
stub_pid=
cleanup() {
  status=$?
  if [ "$status" -ne 0 ] && [ -f "$scratch/stub.log" ]; then
    echo "memoar desktop: what the stub archive was asked" >&2
    cat "$scratch/stub.log" >&2
  fi
  if [ -n "$stub_pid" ]; then kill "$stub_pid" 2>/dev/null || true; fi
  rm -rf "$scratch"
}
trap cleanup EXIT HUP INT TERM

session_dir="$scratch/home/.claude/projects/-memoar-desktop-test"
mkdir -p "$session_dir" "$scratch/config" "$scratch/data"
printf '{"type":"user","message":{"role":"user","content":"desktop test"}}\n' \
  >"$session_dir/0198d8d0-977c-777b-9f8f-0f6d8416eb01.jsonl"

# Chat accounts (account sync) as App.test.tsx expects them: ChatGPT synced
# with three chats, Claude signed out. The web view stays off, so no test
# opens a sign-in window or reaches a real service.
accounts="$scratch/data/account-sync"
mkdir -p "$accounts/chatgpt" "$accounts/claude"
printf '{"connected":true,"known":{"c1":"1","c2":"1","c3":"1"},"files":{"file-a":{"id":"file-a","conversation":"c1","name":"diagram.png","status":{"kind":"pending"}},"file-b":{"id":"file-b","conversation":"c2","status":{"kind":"fetched"}},"file-c":{"id":"file-c","conversation":"c3","status":{"kind":"notFetched","reason":"the service no longer has it"}}},"listingComplete":true,"lastSyncAt":"%s","health":{"kind":"ok"}}\n' \
  "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$accounts/chatgpt/state.json"
# A returning account with an expired session, distinct from an unfinished first login.
printf '{"connected":true,"lastSyncAt":"2026-01-01T00:00:00Z","health":{"kind":"needsSignIn"}}\n' >"$accounts/claude/state.json"
export MEMOAR_ACCOUNT_SYNC_WEBVIEW=0

# Parallel worktrees use the same test endpoint. Only trust the ready signal
# from our own process. Allow a concurrent desktop suite to finish first.
deadline=$((SECONDS + 300))
while :; do
  "$target_dir/debug/examples/stub_archive$(exe_suffix)" "$stub_address" >"$scratch/stub.log" 2>&1 &
  stub_pid=$!
  for _ in $(seq 1 300); do
    if grep -q listening "$scratch/stub.log" 2>/dev/null; then break; fi
    if ! kill -0 "$stub_pid" 2>/dev/null; then break; fi
    sleep 0.2
  done
  if grep -q listening "$scratch/stub.log"; then break; fi
  if ! grep -q AddrInUse "$scratch/stub.log" || [ "$SECONDS" -ge "$deadline" ]; then break; fi
  wait "$stub_pid" || true
  stub_pid=
  echo "memoar desktop: waiting for the test archive port" >&2
  sleep 5
done
if ! grep -q listening "$scratch/stub.log"; then
  echo "memoar desktop: the stub archive did not start" >&2
  cat "$scratch/stub.log" >&2
  exit 1
fi

# "Connect your agents" registers the memoar command for agents to start. A
# placeholder stands in for it: nothing runs it, the tests only read the
# config entries written for it.
printf '' >"$scratch/memoar$(exe_suffix)"

# Connecting an agent writes into its config, found under the capture home
# unless one of these points elsewhere. Unset, every write stays in scratch.
unset CLAUDE_CONFIG_DIR CODEX_HOME GEMINI_CLI_HOME GOOSE_PATH_ROOT CLINE_DATA_DIR \
  CLINE_DIR COPILOT_HOME MEMOAR_ENDPOINT

MEMOAR_CONFIG_DIR=$(native_path "$scratch/config") \
  MEMOAR_DATA_DIR=$(native_path "$scratch/data") \
  MEMOAR_CAPTURE_HOME=$(native_path "$scratch/home") \
  MEMOAR_CLI=$(native_path "$scratch/memoar$(exe_suffix)") \
  nsh test "$@"
