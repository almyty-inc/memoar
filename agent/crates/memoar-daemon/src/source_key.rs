//! The one spelling of a source path the queue keys its rows by.
//!
//! A row is identified by its hash and its source path as text. The same
//! file reached by two spellings used to be two rows: on Windows a path
//! built with `join("a/b")` keeps its forward slashes, while discovery
//! rebuilds paths from their components with backslashes. A file queued one
//! way was then not recognised when the scan found it the other way, and it
//! was uploaded and declared a second time under a second source path.

use std::path::{Path, PathBuf};

/// `path` rebuilt from its components: one separator per platform, no
/// repeated separators and no `.` segments. `..` is kept, because resolving
/// it without the file system can name a different file.
pub(crate) fn source_key(path: &Path) -> String {
    path.components()
        .collect::<PathBuf>()
        .to_string_lossy()
        .into_owned()
}

#[cfg(test)]
mod tests {
    use super::source_key;
    use crate::OfflineQueue;
    use std::path::Path;

    #[test]
    fn spellings_of_one_path_share_a_key() {
        let base = Path::new("fixture-home").join(".claude");
        let canonical = source_key(&base.join("projects").join("a").join("s.jsonl"));
        for spelling in [
            base.join("projects/a/s.jsonl"),
            base.join("projects/./a//s.jsonl"),
            base.join(format!("projects{}a/s.jsonl", std::path::MAIN_SEPARATOR)),
        ] {
            assert_eq!(source_key(&spelling), canonical, "{spelling:?}");
        }
        assert_ne!(
            source_key(&base.join("projects/b/../a/s.jsonl")),
            canonical,
            "a parent segment is not resolved by text"
        );
    }

    #[test]
    fn a_file_queued_by_another_spelling_is_one_row() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("projects").join("a");
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("s.jsonl");
        std::fs::write(&file, "{}\n").unwrap();
        let queue = OfflineQueue::open(&temp.path().join("queue.sqlite3")).unwrap();
        let first = queue
            .enqueue("claude-code", &temp.path().join("projects/./a/s.jsonl"))
            .unwrap();
        assert_eq!(first.source_path, source_key(&file));
        let metadata = std::fs::metadata(&file).unwrap();
        assert!(
            queue
                .already_queued(&file, &metadata, crate::RedactionConfig::disabled())
                .unwrap()
        );
        queue.enqueue("claude-code", &file).unwrap();
        assert_eq!(queue.counts().unwrap().pending, 1);
    }
}
