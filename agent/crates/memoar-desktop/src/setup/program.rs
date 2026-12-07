//! The `memoar` command that agents start to reach the archive.
//!
//! An agent runs memoar's MCP server as a program of its own (`memoar mcp`).
//! The CLI registers itself for that. The app cannot: what NSH packages is a
//! window, not a command-line program. So it registers the `memoar` command
//! installed on this computer, found where the installers put it, and says so
//! when there is none.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// Names the program explicitly, ahead of every other place.
pub const PROGRAM_VAR: &str = "MEMOAR_CLI";

fn file_name() -> &'static str {
    if cfg!(windows) {
        "memoar.exe"
    } else {
        "memoar"
    }
}

/// Every place the program may be, most specific first: the variable, the
/// `PATH`, then where `install.sh`, `install.ps1`, Homebrew and Cargo put
/// it. A desktop app started from the Dock or a launcher does not see the
/// shell's `PATH`, which is why the fixed places are listed as well.
#[must_use]
pub fn candidates(lookup: &dyn Fn(&str) -> Option<OsString>) -> Vec<PathBuf> {
    let name = file_name();
    let mut found = Vec::new();
    if let Some(explicit) = lookup(PROGRAM_VAR).filter(|value| !value.is_empty()) {
        found.push(PathBuf::from(explicit));
    }
    if let Some(path) = lookup("PATH") {
        found.extend(std::env::split_paths(&path).map(|dir| dir.join(name)));
    }
    let home = lookup("HOME")
        .or_else(|| lookup("USERPROFILE"))
        .filter(|value| !value.is_empty())
        .map(PathBuf::from);
    if let Some(home) = home {
        found.push(home.join(".local").join("bin").join(name));
        found.push(home.join(".cargo").join("bin").join(name));
    }
    if let Some(local) = lookup("LOCALAPPDATA").filter(|value| !value.is_empty()) {
        found.push(
            PathBuf::from(local)
                .join("Programs")
                .join("Memoar")
                .join("bin")
                .join(name),
        );
    }
    if !cfg!(windows) {
        for dir in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] {
            found.push(Path::new(dir).join(name));
        }
    }
    found
}

/// The first candidate that is a file, as an absolute path without links,
/// which is how the CLI registers itself.
#[must_use]
pub fn find_with(
    lookup: &dyn Fn(&str) -> Option<OsString>,
    is_file: &dyn Fn(&Path) -> bool,
) -> Option<PathBuf> {
    candidates(lookup)
        .into_iter()
        .filter(|path| path.is_absolute())
        .find(|path| is_file(path))
        .map(|path| path.canonicalize().unwrap_or(path))
}

/// The `memoar` command on this computer, if there is one.
#[must_use]
pub fn find() -> Option<PathBuf> {
    find_with(&|name| std::env::var_os(name), &Path::is_file)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env<'a>(pairs: &'a [(&'a str, &'a str)]) -> impl Fn(&str) -> Option<OsString> + 'a {
        move |name| {
            pairs
                .iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| OsString::from(value))
        }
    }

    #[test]
    fn the_variable_comes_first_then_the_path() {
        let lookup = env(&[(PROGRAM_VAR, "/scratch/memoar"), ("PATH", "/a/bin")]);
        let found = candidates(&lookup);
        assert_eq!(found[0], PathBuf::from("/scratch/memoar"));
        assert_eq!(found[1], Path::new("/a/bin").join(file_name()));
    }

    #[test]
    fn the_installers_places_are_searched_without_a_path() {
        let lookup = env(&[("HOME", "/home/person")]);
        let found = candidates(&lookup);
        assert!(found.contains(&Path::new("/home/person/.local/bin").join(file_name())));
        assert!(found.contains(&Path::new("/home/person/.cargo/bin").join(file_name())));
    }

    #[test]
    fn the_first_file_that_exists_wins() {
        let temp = tempfile::tempdir().unwrap();
        let first = temp.path().join("one");
        let second = temp.path().join("two");
        std::fs::create_dir_all(&second).unwrap();
        std::fs::write(second.join(file_name()), b"").unwrap();
        let path = std::env::join_paths([&first, &second]).unwrap();
        let path = path.to_string_lossy().into_owned();
        let pairs = [("PATH", path.as_str())];
        let lookup = env(&pairs);

        let found = find_with(&lookup, &Path::is_file).unwrap();

        assert_eq!(
            found,
            second.join(file_name()).canonicalize().unwrap(),
            "the missing first entry is skipped"
        );
    }

    #[test]
    fn nothing_found_is_none() {
        let lookup = env(&[("PATH", "/nowhere")]);
        assert_eq!(find_with(&lookup, &|_| false), None);
    }
}
