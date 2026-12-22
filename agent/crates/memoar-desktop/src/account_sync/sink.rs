//! Fetched conversations into the offline queue, the way capture queues a
//! session file: written under the data directory, then queued with the
//! service's source id, and uploaded by the next sync like any other artifact.
//!
//! The bytes are the service's answer, unchanged. A conversation fetched again
//! after it changed overwrites its file, and the queue sends the new bytes as
//! it does for a transcript that grew.

use std::path::{Path, PathBuf};

use memoar_daemon::{OfflineQueue, RedactionConfig};

use super::engine::Sink;
use super::service::{ServiceInfo, Summary};
use super::state::{ServiceDir, SyncState, write_atomically};

pub struct QueueSink {
    dir: ServiceDir,
    queue_file: PathBuf,
    redaction: RedactionConfig,
    queue: Option<OfflineQueue>,
}

impl QueueSink {
    #[must_use]
    pub fn new(data_dir: &Path, service: &str, redaction: RedactionConfig) -> Self {
        Self {
            dir: ServiceDir::new(data_dir, service),
            // The CLI's queue, so capture's own sync uploads these too.
            queue_file: data_dir.join("queue.sqlite3"),
            redaction,
            queue: None,
        }
    }

    /// Account listings report only changed chats. Reapply a stronger path
    /// mask to eligible cached files without requesting them from the service.
    pub(super) fn refresh_masks(
        &mut self,
        info: &ServiceInfo,
        state: &SyncState,
    ) -> Result<(), String> {
        let masks = self.redaction;
        if !masks.home_paths || state.known.is_empty() {
            return Ok(());
        }
        let dir = self.dir.conversations();
        let queue = self.queue()?;
        for id in state.known.keys() {
            queue
                .refresh_masked_file(info.source, &dir.join(file_name(id)), masks)
                .map_err(|error| error.to_string())?;
        }
        Ok(())
    }

    fn queue(&mut self) -> Result<&OfflineQueue, String> {
        if self.queue.is_none() {
            let opened = OfflineQueue::open(&self.queue_file).map_err(|error| error.to_string())?;
            self.queue = Some(opened);
        }
        self.queue
            .as_ref()
            .ok_or_else(|| "the queue did not open".to_owned())
    }
}

/// A file name for a conversation id: the id itself when it is safe, which
/// every service's ids so far are.
#[must_use]
pub fn file_name(id: &str) -> String {
    let safe: String = id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    format!("{safe}.json")
}

/// The masks the CLI's configuration sets, read as capture reads them.
#[must_use]
pub fn configured_redaction(config_dir: &Path) -> RedactionConfig {
    std::fs::read(config_dir.join("config.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .and_then(|config| config.get("redaction").cloned())
        .and_then(|value| serde_json::from_value(value).ok())
        .unwrap_or_default()
}

impl Sink for QueueSink {
    fn store(
        &mut self,
        service: &ServiceInfo,
        summary: &Summary,
        bytes: &[u8],
    ) -> Result<(), String> {
        let path = self.dir.conversations().join(file_name(&summary.id));
        write_atomically(&path, bytes).map_err(|error| error.to_string())?;
        let redaction = self.redaction;
        self.queue()?
            .enqueue_with_redaction(service.source, &path, redaction)
            .map_err(|error| error.to_string())?;
        Ok(())
    }

    fn checkpoint(&mut self, state: &SyncState) {
        // A state that could not be saved costs a repeated fetch, not data.
        let _ = self.dir.save(state);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_conversation_id_is_a_safe_file_name() {
        assert_eq!(file_name("6751a2b0-0c1d"), "6751a2b0-0c1d.json");
        assert_eq!(file_name("../etc/passwd"), "___etc_passwd.json");
    }

    #[test]
    fn a_fetched_conversation_is_queued_under_the_service_source() {
        let temp = tempfile::tempdir().unwrap();
        let mut sink = QueueSink::new(temp.path(), "chatgpt", RedactionConfig::disabled());
        let info = ServiceInfo {
            id: "chatgpt",
            name: "ChatGPT",
            source: "chatgpt-web",
            home: "https://chatgpt.com/",
            sign_in: "https://chatgpt.com/",
        };
        let summary = Summary {
            id: "c1".to_owned(),
            updated: "1".to_owned(),
        };

        sink.store(&info, &summary, b"{\"mapping\":{}}").unwrap();

        let file = temp
            .path()
            .join("account-sync/chatgpt/conversations/c1.json");
        assert_eq!(std::fs::read(&file).unwrap(), b"{\"mapping\":{}}");
        let queue = OfflineQueue::open(&temp.path().join("queue.sqlite3")).unwrap();
        let pending = queue.pending(10).unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].source, "chatgpt-web");
    }

    #[test]
    fn the_masks_come_from_the_cli_configuration() {
        let temp = tempfile::tempdir().unwrap();
        std::fs::write(
            temp.path().join("config.json"),
            r#"{"redaction":{"secrets":true,"emailAddresses":false,"homePaths":true}}"#,
        )
        .unwrap();
        let masks = configured_redaction(temp.path());
        assert!(masks.secrets && masks.home_paths && !masks.email_addresses);
        assert!(!configured_redaction(&temp.path().join("absent")).secrets);
    }
}
