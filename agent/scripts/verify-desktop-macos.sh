#!/usr/bin/env bash
# Check the actual disk image and its app without installing or launching it.
set -euo pipefail

dmg=${1:?usage: bash agent/scripts/verify-desktop-macos.sh <Memoar.dmg>}
[[ $(uname -s) == Darwin && -f "$dmg" && "$dmg" == *.dmg ]] || {
  echo "Expected a Memoar disk image on macOS" >&2
  exit 2
}

hdiutil verify "$dmg"
spctl --assess --verbose=2 --type open --context context:primary-signature "$dmg"
xcrun stapler validate "$dmg"

mount=$(mktemp -d "${TMPDIR:-/tmp}/memoar-verify.XXXXXX")
attached=0
cleanup() {
  if [[ "$attached" == 1 ]]; then hdiutil detach "$mount"; fi
  if [[ -d "$mount" ]]; then rmdir "$mount"; fi
}
trap cleanup EXIT
hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$dmg"
attached=1
app="$mount/Memoar.app"
codesign --verify --deep --strict --verbose=2 -R='identifier "dev.memoar.desktop" and anchor apple generic' "$app"
spctl --assess --verbose=2 --type execute "$app"
echo "Gatekeeper accepted the Memoar disk image and app."
