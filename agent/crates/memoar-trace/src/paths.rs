//! Paths from a transcript, made relative to the repository root.
//!
//! A tool sees the path the agent used: absolute, or relative to the session's
//! working directory, and on macOS often through `/var` where git reports
//! `/private/var`. Both sides are compared as given and as resolved.

use std::path::{Component, Path, PathBuf};

/// `path` relative to `root`, with `/` separators, or `None` when it is
/// outside the repository or cannot be placed.
#[must_use]
pub fn relative_to_repo(path: &str, cwd: Option<&str>, root: &Path) -> Option<String> {
    let given = Path::new(path);
    let absolute = if given.is_absolute() {
        given.to_path_buf()
    } else {
        Path::new(cwd?).join(given)
    };
    let absolute = lexical(&absolute);
    let roots = [root.to_path_buf(), resolved(root)];
    let candidates = [absolute.clone(), resolved(&absolute)];
    for candidate in &candidates {
        for root in &roots {
            if let Ok(rest) = candidate.strip_prefix(root) {
                let parts: Vec<String> = rest
                    .components()
                    .filter_map(|c| match c {
                        Component::Normal(part) => Some(part.to_string_lossy().into_owned()),
                        _ => None,
                    })
                    .collect();
                if !parts.is_empty() {
                    return Some(parts.join("/"));
                }
            }
        }
    }
    None
}

/// The path with symlinks resolved. A file that no longer exists is resolved
/// through its nearest existing parent.
fn resolved(path: &Path) -> PathBuf {
    if let Ok(real) = path.canonicalize() {
        return real;
    }
    match (path.parent(), path.file_name()) {
        (Some(parent), Some(name)) if parent != path => resolved(parent).join(name),
        _ => path.to_path_buf(),
    }
}

/// `.` and `..` removed without touching the file system.
fn lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::relative_to_repo;
    use std::path::Path;

    #[test]
    fn absolute_and_relative_paths_land_on_the_same_repository_path() {
        let root = Path::new("/nonexistent/repo");
        assert_eq!(
            relative_to_repo("/nonexistent/repo/src/a.rs", None, root).as_deref(),
            Some("src/a.rs")
        );
        assert_eq!(
            relative_to_repo("./a.rs", Some("/nonexistent/repo/src"), root).as_deref(),
            Some("src/a.rs")
        );
        assert_eq!(
            relative_to_repo("../b.rs", Some("/nonexistent/repo/src"), root).as_deref(),
            Some("b.rs")
        );
    }

    #[test]
    fn paths_outside_the_repository_are_dropped() {
        let root = Path::new("/nonexistent/repo");
        assert_eq!(relative_to_repo("/elsewhere/a.rs", None, root), None);
        assert_eq!(relative_to_repo("a.rs", None, root), None);
        assert_eq!(relative_to_repo("/nonexistent/repo", None, root), None);
    }
}
