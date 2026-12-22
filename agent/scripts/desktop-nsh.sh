# Sourced by test-desktop.sh and package-desktop.sh: the pinned NSH CLI and
# where the desktop app lives. Keep NSH_VERSION equal to the `nsh-*` versions
# in agent/crates/memoar-desktop/Cargo.toml.

NSH_VERSION=0.2.0
desktop_dir=$(CDPATH= cd -- "$(dirname -- "$0")/../crates/memoar-desktop" && pwd)

# Use the pinned CLI even if another installation takes precedence on PATH.
has_pinned_nsh() {
  local version
  version=$(nsh -V 2>/dev/null) || return 1
  [[ "$version" == "nsh $NSH_VERSION" || "$version" == "nsh $NSH_VERSION "* ]]
}

ensure_nsh() {
  if has_pinned_nsh; then return 0; fi
  local root=${CARGO_INSTALL_ROOT:-${CARGO_HOME:-"$HOME/.cargo"}}
  export PATH="$root/bin:$PATH"
  if has_pinned_nsh; then return 0; fi
  echo "memoar desktop: installing nsh $NSH_VERSION" >&2
  cargo install nsh-cli --version "$NSH_VERSION" --locked --root "$root"
  has_pinned_nsh || { echo "memoar desktop: nsh $NSH_VERSION is unavailable" >&2; return 1; }
}

# The desktop this runs on, as `nsh package --target` names it.
host_target() {
  case "$(uname -s)" in
    Darwin) echo macos ;;
    Linux) echo linux ;;
    MINGW* | MSYS* | CYGWIN* | Windows_NT) echo windows ;;
    *)
      echo "memoar desktop: unsupported system $(uname -s)" >&2
      return 1
      ;;
  esac
}

# `.exe` on Windows, nothing elsewhere.
exe_suffix() {
  if [ "$(host_target)" = windows ]; then echo .exe; fi
}

# A path as native programs read it. Git Bash on Windows spells paths
# `/d/a/...`, which neither Rust nor actions/upload-artifact understand, so
# there it becomes `D:/a/...`. Elsewhere it is returned unchanged.
native_path() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else echo "$1"; fi
}