//! Matching a collected path against a declared pattern.

use std::path::{Path, PathBuf};

/// Whether one collected path is named by one declared pattern.
///
/// A pattern with no `*` is a root or an exact file, and keeps the behaviour it
/// had: everything at or beneath it. That is what `MEMOAR_CAPTURE_HOME`-style
/// overrides rely on, and what a plain path like `.claude/history.jsonl` means.
pub(crate) fn path_matches_pattern(pattern: &Path, path: &Path) -> bool {
    let pattern_text = pattern.to_string_lossy();
    if !pattern_text.contains('*') {
        return path == pattern || path.starts_with(pattern);
    }
    let pattern_parts: Vec<_> = pattern.components().collect();
    let path_parts: Vec<_> = path.components().collect();
    if pattern_parts.len() != path_parts.len() {
        return false;
    }
    pattern_parts
        .iter()
        .zip(path_parts.iter())
        .all(|(expected, actual)| {
            crate::memory::matches_segment(
                &expected.as_os_str().to_string_lossy(),
                &actual.as_os_str().to_string_lossy(),
            )
        })
}

/// Can any descendant of this directory pass the final file matcher?
/// Plain roots also allow descendants. A glob needs at least one component
/// remaining for the file itself.
pub(crate) fn can_descend(pattern: &Path, directory: &Path) -> bool {
    if !pattern.to_string_lossy().contains('*') {
        return directory.starts_with(pattern) || pattern.starts_with(directory);
    }
    let mut parts = pattern.components();
    for dir in directory.components() {
        let Some(expected) = parts.next() else {
            return false;
        };
        if !crate::memory::matches_segment(
            &expected.as_os_str().to_string_lossy(),
            &dir.as_os_str().to_string_lossy(),
        ) {
            return false;
        }
    }
    parts.next().is_some()
}

pub(crate) fn expand_pattern(home: &Path, pattern: &str) -> PathBuf {
    home.join(pattern)
}

pub(crate) fn pattern_root(pattern: &Path) -> PathBuf {
    let mut root = PathBuf::new();
    for component in pattern.components() {
        let text = component.as_os_str().to_string_lossy();
        if text.contains('*') || text.contains('<') || text.contains('{') {
            break;
        }
        root.push(component);
    }
    root
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_directories_that_can_contain_transcripts_are_walked() {
        let pattern = Path::new("brain/*/.system_generated/logs/transcript.jsonl");
        let target = Path::new("brain/abc/.system_generated/logs/transcript.jsonl");
        assert!(path_matches_pattern(pattern, target));
        for ancestor in target.ancestors().skip(1) {
            assert!(can_descend(pattern, ancestor));
        }
        assert!(!can_descend(pattern, target));
        assert!(!can_descend(pattern, Path::new("brain/abc/images")));
        assert!(!can_descend(
            pattern,
            Path::new("brain/abc/.system_generated/cache")
        ));
        assert!(can_descend(Path::new("brain"), Path::new("brain/a/b")));
    }

    #[test]
    fn discovery_can_reach_every_declared_pattern() {
        use crate::{OperatingSystem, SOURCES};
        for spec in SOURCES {
            for os in [
                OperatingSystem::Macos,
                OperatingSystem::Linux,
                OperatingSystem::Windows,
            ] {
                for pattern in spec.paths_for(os) {
                    let example = PathBuf::from(pattern.replace('*', "sample"));
                    let pattern = Path::new(pattern);
                    assert!(path_matches_pattern(pattern, &example));
                    for dir in example.ancestors().skip(1) {
                        assert!(can_descend(pattern, dir), "{pattern:?} via {dir:?}");
                    }
                }
            }
        }
    }
}
