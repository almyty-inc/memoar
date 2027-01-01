//! The added lines of a commit, from the headers of a zero-context diff.
//!
//! Only `+++` and `@@` lines are read. The changed lines themselves pass
//! through memory and are dropped.

use crate::trail::LineRange;
use std::collections::BTreeMap;

/// New-side line ranges per path, from `git show -U0 --no-prefix` output.
#[must_use]
pub fn added_lines(diff: &str) -> BTreeMap<String, Vec<LineRange>> {
    let mut files: BTreeMap<String, Vec<LineRange>> = BTreeMap::new();
    let mut current: Option<String> = None;
    // Inside a hunk, an added line `++ x` prints as `+++ x`. File headers
    // only come between `diff --git` and the first `@@`.
    let mut in_header = false;
    for line in diff.lines() {
        if line.starts_with("diff --git ") {
            in_header = true;
            current = None;
        } else if in_header && let Some(path) = line.strip_prefix("+++ ") {
            current = (path != "/dev/null").then(|| unquote(path));
            if let Some(path) = &current {
                files.entry(path.clone()).or_default();
            }
        } else if line.starts_with("@@ ") {
            in_header = false;
            if let (Some(path), Some(range)) = (&current, new_side(line)) {
                files.entry(path.clone()).or_default().push(range);
            }
        }
    }
    files
}

/// `@@ -12,3 +14,5 @@` gives 14 to 18. A count of 0 is a pure deletion.
fn new_side(header: &str) -> Option<LineRange> {
    let plus = header
        .split_whitespace()
        .find(|part| part.starts_with('+'))?;
    let mut numbers = plus[1..].split(',');
    let start: u32 = numbers.next()?.parse().ok()?;
    let count: u32 = match numbers.next() {
        Some(count) => count.parse().ok()?,
        None => 1,
    };
    if start == 0 || count == 0 {
        return None;
    }
    Some(LineRange {
        start,
        end: start + count - 1,
    })
}

/// Git quotes paths with unusual bytes unless `core.quotePath` is off, which
/// the caller sets. A path with a tab or newline is still quoted; keep it as
/// printed rather than guess.
fn unquote(path: &str) -> String {
    path.trim_end_matches('\t').to_string()
}

#[cfg(test)]
mod tests {
    use super::added_lines;
    use crate::trail::LineRange;

    #[test]
    fn hunk_headers_give_new_side_ranges_per_file() {
        let diff = "diff --git src/a.rs src/a.rs\n--- src/a.rs\n+++ src/a.rs\n@@ -1,0 +1,3 @@\n+x\n@@ -10 +13 @@\n-y\n+z\n@@ -20,2 +22,0 @@\n-gone\ndiff --git old.rs old.rs\n--- old.rs\n+++ /dev/null\n@@ -1 +0,0 @@\n-w\n";
        let files = added_lines(diff);
        assert_eq!(
            files.get("src/a.rs").cloned().unwrap_or_default(),
            vec![
                LineRange { start: 1, end: 3 },
                LineRange { start: 13, end: 13 }
            ]
        );
        assert!(!files.contains_key("old.rs"));
    }
}
