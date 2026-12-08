//! How many sessions each agent has put in this machine's queue.
//!
//! Read from the queue the CLI keeps, so the count includes what the CLI or
//! its service captured as well as what the app did.

use memoar_connectors::SOURCES;
use memoar_daemon::OfflineQueue;
use serde::Serialize;

use crate::paths::Paths;

/// The CLI's queue file in the data directory (`RuntimePaths::queue_file`).
const QUEUE_FILE: &str = "queue.sqlite3";

/// One agent and the sessions captured from it.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentCount {
    /// The agent's display name, or the source id for one this build does
    /// not know.
    pub name: String,
    pub sessions: u64,
}

/// The display name of source `id`.
#[must_use]
pub fn display_name(id: &str) -> String {
    SOURCES
        .iter()
        .find(|source| source.id == id)
        .map_or_else(|| id.to_owned(), |source| source.display_name.to_owned())
}

/// Most sessions first, then by name, leaving out agents with none.
#[must_use]
pub fn named(counts: Vec<(String, u64)>) -> Vec<AgentCount> {
    let mut agents: Vec<AgentCount> = counts
        .into_iter()
        // Chat accounts have lines of their own (account sync).
        .filter(|(id, sessions)| *sessions > 0 && !crate::account_sync::is_account_source(id))
        .map(|(id, sessions)| AgentCount {
            name: display_name(&id),
            sessions,
        })
        .collect();
    agents.sort_by(|a, b| {
        b.sessions
            .cmp(&a.sessions)
            .then_with(|| a.name.cmp(&b.name))
    });
    agents
}

/// Empty when there is no queue yet or it cannot be read: the counts are a
/// convenience and never a reason to fail a status read.
#[must_use]
pub fn agents(paths: &Paths) -> Vec<AgentCount> {
    let file = paths.data_dir.join(QUEUE_FILE);
    if !file.exists() {
        return Vec::new();
    }
    OfflineQueue::open(&file)
        .and_then(|queue| queue.files_by_source())
        .map(named)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_the_agents_and_puts_the_busiest_first() {
        let agents = named(vec![
            ("codex".to_owned(), 47),
            ("claude-code".to_owned(), 117),
            ("someday-agent".to_owned(), 3),
            ("cursor".to_owned(), 0),
        ]);

        assert_eq!(
            agents,
            vec![
                AgentCount {
                    name: "Claude Code".to_owned(),
                    sessions: 117
                },
                AgentCount {
                    name: "Codex CLI".to_owned(),
                    sessions: 47
                },
                AgentCount {
                    name: "someday-agent".to_owned(),
                    sessions: 3
                },
            ]
        );
    }

    #[test]
    fn a_machine_without_a_queue_has_no_counts() {
        let temp = tempfile::tempdir().unwrap();
        let paths = Paths {
            config_dir: temp.path().join("config"),
            data_dir: temp.path().join("data"),
            home: temp.path().join("home"),
        };

        assert!(agents(&paths).is_empty());
        assert!(!paths.data_dir.exists(), "reading counts creates nothing");
    }
}
