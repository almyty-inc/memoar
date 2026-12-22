#!/usr/bin/env bash
# Exercise the ticket handling with shell stubs. No Apple account or Mac needed.
set -euo pipefail

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
script=$(cd "$(dirname "$0")" && pwd)/macos-sign.sh

codesign() {
  if [[ "$1" == -dv ]]; then echo "TeamIdentifier=test"; fi
}

xcrun() {
  case "$1 $2" in
    "notarytool submit") echo '{"id":"test","status":"Accepted"}' ;;
    "stapler staple"|"stapler validate") [[ "$2" != "$fail_step" ]] ;;
    *) return 2 ;;
  esac
}
export -f codesign xcrun

check_result() {
  local step=$1 status="$work/$1.status"
  export fail_step="$step"
  # Isolate all inputs, including the signing script's temporary directory.
  (
    unset APPLE_API_KEY_P8 APPLE_API_KEY_ID APPLE_API_ISSUER_ID
    export APPLE_TEAM_ID=test APPLE_ID=stub APPLE_APP_PASSWORD=stub
    export RUNNER_TEMP="$work"
    bash "$script" notarize "$status" "$work/test.dmg"
  )
}

for step in staple validate; do
  if check_result "$step"; then
    echo "Expected failure at $step" >&2
    exit 1
  fi
  if [[ -s "$work/$step.status" ]]; then
    echo "Recorded success after $step failed" >&2
    exit 1
  fi
done
check_result success
grep -Fx 'notarization: accepted and stapled (test)' "$work/success.status"
