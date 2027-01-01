#!/usr/bin/env bash
# Runs what CI runs, on this machine, before a push spends Actions minutes.
#
#   scripts/ci-local.sh [--quick] [--no-desktop]
#
# Mirrors .github/workflows/ci.yml (verify, data-gates) and the native half of
# agent-distribution.yml (Rust and desktop checks on this OS). It stops at the
# first failure. --quick skips the data gates and the desktop window tests,
# which are the slow parts. --no-desktop skips only the desktop app.
#
# Not covered here: compose-e2e builds the whole Compose stack and ends with
# `down -v`. Run agent/scripts/e2e-compose.sh against a running archive
# instead (MEMOAR_E2E_ENDPOINT). The other two operating systems of the
# distribution matrix only run in CI.
set -euo pipefail

quick=0
desktop=1
for argument in "$@"; do
  case "$argument" in
    --quick) quick=1 ;;
    --no-desktop) desktop=0 ;;
    *) echo "unknown option: $argument" >&2; exit 2 ;;
  esac
done

cd "$(dirname -- "$0")/.."
started=$(date +%s)

step() {
  printf '\n== %s\n' "$1"
  shift
  "$@"
}

# verify (ci.yml)
step "npm ci" npm ci --no-audit --no-fund --loglevel=error
# The extension's lint, typecheck and tests read the shared account sync
# engine's WebAssembly bindings. Needs `rustup target add wasm32-unknown-unknown`
# and `cargo install wasm-bindgen-cli --version 0.2.132 --locked`.
step "account sync wasm" npm run build:wasm --workspace @memoar/extension
step "contracts" make contracts-check
step "version pins" node scripts/check-version-pins.mjs
step "product version" node scripts/release/check-versions.mjs --all
step "notarization reporting" bash scripts/release/macos-sign.test.sh
step "lint" npm run lint
step "npm advisories" node scripts/audit-check.mjs
step "npm test" npm test
step "build" npm run build
step "cargo fmt" cargo fmt --all --manifest-path agent/Cargo.toml -- --check
step "clippy" cargo clippy --workspace --all-targets --manifest-path agent/Cargo.toml -- -D warnings
step "cargo test" cargo test --workspace --all-targets --manifest-path agent/Cargo.toml
if command -v cargo-audit >/dev/null 2>&1; then
  step "Rust advisories" cargo audit --file agent/Cargo.lock
else
  echo "warning: cargo-audit is not installed, Rust advisories not checked (cargo install cargo-audit --locked)" >&2
fi
if command -v docker >/dev/null 2>&1; then
  step "compose config" docker compose -f deploy/docker-compose.dev.yml config --quiet
fi

# agent-distribution.yml, this OS only
step "robot contract" cargo test --manifest-path agent/Cargo.toml -p memoar-cli --test robot_cli
if [ "$desktop" = 1 ]; then
  step "desktop fmt" cargo fmt --manifest-path agent/crates/memoar-desktop/Cargo.toml --check
  step "desktop clippy" cargo clippy --manifest-path agent/crates/memoar-desktop/Cargo.toml --locked --all-targets -- -D warnings
  if [ "$quick" = 0 ]; then
    step "desktop tests" agent/scripts/test-desktop.sh
  fi
fi

# data-gates (ci.yml)
if [ "$quick" = 0 ]; then
  step "migrations and RLS" sh -c 'cd server && npx vitest run test/migrations.test.ts test/rls.test.ts'
  step "100k search benchmark" sh -c 'cd server && MEMOAR_TEST_PERF=1 npx vitest run test/perf-100k.test.ts'
fi

printf '\nci-local passed in %ss\n' "$(( $(date +%s) - started ))"
