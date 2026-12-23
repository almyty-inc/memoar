//! The workspace a session was recorded in, for the project rules of the policy.
//!
//! Session formats name it in a `cwd` field near the top of the file: Claude
//! Code on each record, Codex in its session metadata. A directory can also
//! hold subagents in separate worktrees. Never apply the first subagent's
//! policy decision to every transcript in its parent directory.

use crate::policy::{CapturePolicy, Verdict};
use regex::Regex;
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;

/// How much of a file is read looking for the workspace.
const HEAD_BYTES: usize = 64 * 1024;

#[derive(Debug, Default)]
pub struct WorkspaceResolver {
    by_project_dir: HashMap<PathBuf, Option<String>>,
}

impl WorkspaceResolver {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// The answer already known without reading `path`, if there is one.
    #[must_use]
    pub fn cached(&self, source: &str, path: &Path) -> Option<Option<String>> {
        let dir = claude_project_dir(source, path)?;
        self.by_project_dir.get(&dir).cloned()
    }

    /// Only skip an entire directory if its own path is also excluded.
    pub(crate) fn excluded_directory(
        &self,
        source: &str,
        path: &Path,
        policy: &CapturePolicy,
    ) -> bool {
        self.cached(source, path)
            .is_some_and(|known| policy.by_project(known.as_deref()) != Verdict::Capture)
            && claude_project_dir(source, path)
                .and_then(|dir| decode_project_dir(&dir))
                .is_some_and(|name| policy.by_project(Some(&name)) == Verdict::Excluded)
    }

    /// Check a transcript's own workspace and its owning session separately.
    /// A parent can exclude a child, but cannot override a child's exclusion.
    pub(crate) fn for_policy(
        &mut self,
        source: &str,
        path: &Path,
        bytes: Option<&[u8]>,
        policy: &CapturePolicy,
    ) -> Option<String> {
        if source != "claude-code" || !policy.has_project_rules() {
            return self.resolve(source, path, bytes);
        }
        let own = match bytes {
            Some(data) => cwd_in(&data[..data.len().min(HEAD_BYTES)]),
            None => read_head(path).and_then(|head| cwd_in(&head)),
        };
        let Some(dir) = claude_project_dir(source, path) else {
            return own;
        };
        let nested = path
            .strip_prefix(&dir)
            .ok()
            .filter(|suffix| suffix.components().count() > 1);
        let parent = nested.and_then(|suffix| {
            let Component::Normal(id) = suffix.components().next()? else {
                return None;
            };
            let mut filename = id.to_os_string();
            filename.push(".jsonl");
            read_head(&dir.join(filename)).and_then(|head| cwd_in(&head))
        });
        let result = if parent.is_some() && policy.by_project(parent.as_deref()) != Verdict::Capture
        {
            parent
        } else {
            own.or(parent).or_else(|| decode_project_dir(&dir))
        };
        self.by_project_dir.insert(dir, result.clone());
        result
    }

    /// The workspace of `path`, reading its head unless `bytes` already holds
    /// the file or the directory has been answered for.
    pub fn resolve(&mut self, source: &str, path: &Path, bytes: Option<&[u8]>) -> Option<String> {
        if let Some(known) = self.cached(source, path) {
            return known;
        }
        if memoar_connectors::local_profile(source)
            && let Some(root) = crate::etl::workspace(source, path)
        {
            return Some(root);
        }
        if source == "trae" {
            return None;
        }
        let found = match bytes {
            Some(bytes) => cwd_in(&bytes[..bytes.len().min(HEAD_BYTES)]),
            None => read_head(path).and_then(|head| cwd_in(&head)),
        };
        let Some(dir) = claude_project_dir(source, path) else {
            return found;
        };
        // The directory name is the workspace with its separators flattened to
        // dashes. Lossy, since a dash in a name looks the same, so it is only
        // used when no record in the file names the workspace.
        let answer = found.or_else(|| decode_project_dir(&dir));
        self.by_project_dir.insert(dir, answer.clone());
        answer
    }
}

/// `~/.claude/projects/<dir>` for a Claude Code transcript at any depth below it.
fn claude_project_dir(source: &str, path: &Path) -> Option<PathBuf> {
    if source != "claude-code" {
        return None;
    }
    let mut candidate = path.parent()?;
    loop {
        let parent = candidate.parent()?;
        if parent.file_name().is_some_and(|name| name == "projects")
            && parent
                .parent()
                .and_then(Path::file_name)
                .is_some_and(|name| name == ".claude")
        {
            return Some(candidate.to_path_buf());
        }
        candidate = parent;
    }
}

fn decode_project_dir(dir: &Path) -> Option<String> {
    let name = match dir.components().next_back()? {
        Component::Normal(name) => name.to_string_lossy().into_owned(),
        _ => return None,
    };
    name.starts_with('-').then(|| name.replace('-', "/"))
}

/// The start of the plaintext, so a compressed rollout names its workspace too.
fn read_head(path: &Path) -> Option<Vec<u8>> {
    crate::source_bytes::read_head(path, HEAD_BYTES)
}

/// The first `"cwd": "..."` in a run of JSON records, unescaped.
fn cwd_in(bytes: &[u8]) -> Option<String> {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    let pattern = PATTERN.get_or_init(|| {
        Regex::new(r#""cwd"\s*:\s*"((?:[^"\\]|\\.)*)""#).expect("static pattern compiles")
    });
    let text = String::from_utf8_lossy(bytes);
    let quoted = pattern.captures(&text)?.get(1)?.as_str();
    serde_json::from_str::<String>(&format!("\"{quoted}\""))
        .ok()
        .filter(|cwd| !cwd.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn reads_the_cwd_once_per_claude_project_directory() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join(".claude/projects/-work-app");
        fs::create_dir_all(dir.join("s1/subagents")).unwrap();
        let first = dir.join("a.jsonl");
        fs::write(
            &first,
            "{\"type\":\"summary\"}\n{\"cwd\":\"/work/app\",\"uuid\":\"1\"}\n",
        )
        .unwrap();
        let nested = dir.join("s1/subagents/b.jsonl");
        fs::write(&nested, "{\"cwd\":\"/elsewhere\"}\n").unwrap();

        let mut resolver = WorkspaceResolver::new();
        assert_eq!(resolver.cached("claude-code", &first), None);
        assert_eq!(
            resolver.resolve("claude-code", &first, None).as_deref(),
            Some("/work/app")
        );
        assert_eq!(
            resolver.cached("claude-code", &nested),
            Some(Some("/work/app".to_owned())),
            "a subagent belongs to the project directory it sits in"
        );
    }

    #[test]
    fn a_worktree_never_decides_the_parent_or_a_sibling() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join(".claude/projects/-work-app");
        fs::create_dir_all(dir.join("s/subagents")).unwrap();
        let parent = dir.join("s.jsonl");
        let child = dir.join("s/subagents/a.jsonl");
        let sibling = dir.join("s/subagents/b.jsonl");
        let root = r#"{"cwd":"/work/app"}"#;
        let worktree = r#"{"cwd":"/work/app/.claude/worktrees/test"}"#;
        fs::write(&parent, root).unwrap();
        fs::write(&child, worktree).unwrap();
        fs::write(&sibling, root).unwrap();
        let mut policy = CapturePolicy::everything();
        policy.exclude.push("**/.claude/worktrees/**".to_owned());
        let mut resolver = WorkspaceResolver::new();
        for (file, expected) in [
            (&child, Verdict::Excluded),
            (&parent, Verdict::Capture),
            (&sibling, Verdict::Capture),
            (&child, Verdict::Excluded),
        ] {
            let workspace = resolver.for_policy("claude-code", file, None, &policy);
            assert_eq!(policy.by_project(workspace.as_deref()), expected);
        }
        fs::write(&parent, worktree).unwrap();
        let workspace = resolver.for_policy("claude-code", &sibling, None, &policy);
        assert_eq!(policy.by_project(workspace.as_deref()), Verdict::Excluded);
    }

    #[test]
    fn falls_back_to_the_directory_name_and_reads_other_sources_per_file() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join(".claude/projects/-private-tmp-x");
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.jsonl");
        fs::write(&file, "{\"type\":\"summary\"}\n").unwrap();
        let mut resolver = WorkspaceResolver::new();
        assert_eq!(
            resolver.resolve("claude-code", &file, None).as_deref(),
            Some("/private/tmp/x")
        );
        let rollout = br#"{"type":"session_meta","payload":{"cwd":"C:\\work\\api"}}"#;
        assert_eq!(
            resolver
                .resolve("codex", Path::new("rollout.jsonl"), Some(rollout))
                .as_deref(),
            Some(r"C:\work\api")
        );
        assert_eq!(resolver.resolve("codex", Path::new("x"), Some(b"{}")), None);
    }
}
