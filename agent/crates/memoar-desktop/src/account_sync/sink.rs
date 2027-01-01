//! Fetched conversations into the offline queue, the way capture queues a
//! session file: written under the data directory, then queued with the
//! service's source id, and uploaded by the next sync like any other artifact.
//!
//! The bytes are the service's answer, unchanged. A conversation fetched again
//! after it changed overwrites its file, and the queue sends the new bytes as
//! it does for a transcript that grew. Attachment files go under `files/` by
//! the service's own id and are queued under its file source with their media
//! type and name. The configured masks reach only text files.

use std::path::{Path, PathBuf};

use memoar_daemon::{FileMeta, OfflineQueue, RedactionConfig};

use super::engine::Sink;
use super::files::Download;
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

pub use memoar_cli::chats::{file_name, stored_file_name};

/// Drops the chats and attachments this service queued that the archive has
/// not acknowledged, so a later connection never sends them: it may be another
/// account, or the machine may be signed in to another archive by then.
/// Acknowledged rows stay, and so do the files on disk.
///
/// # Errors
/// When the queue cannot be opened or written.
pub(super) fn discard_unsent(data_dir: &Path, info: &ServiceInfo) -> Result<u64, String> {
    let file = data_dir.join("queue.sqlite3");
    if !file.is_file() {
        return Ok(0);
    }
    OfflineQueue::open(&file)
        .and_then(|queue| queue.discard_unsent(&[info.source, info.file_source]))
        .map_err(|error| error.to_string())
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

    fn store_file(&mut self, service: &ServiceInfo, file: &Download<'_>) -> Result<(), String> {
        let path = self.dir.files().join(stored_file_name(&file.file.id));
        write_atomically(&path, file.bytes).map_err(|error| error.to_string())?;
        let meta = FileMeta {
            content_type: file.content_type.map(str::to_owned),
            file_name: file.file.name.clone(),
        };
        let redaction = self.redaction;
        self.queue()?
            .enqueue_file(service.file_source, &path, &meta, redaction)
            .map_err(|error| error.to_string())?;
        Ok(())
    }

    fn stored(&mut self, id: &str) -> Option<Vec<u8>> {
        std::fs::read(self.dir.conversations().join(file_name(id))).ok()
    }
    fn checkpoint(&mut self, state: &SyncState) {
        // A state that could not be saved costs a repeated fetch, not data.
        let _ = self.dir.save(state);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::account_sync::files::FileRef;

    #[test]
    fn a_conversation_id_is_a_safe_file_name() {
        assert_eq!(file_name("6751a2b0-0c1d"), "6751a2b0-0c1d.json");
        assert_eq!(file_name("../etc/passwd"), "___etc_passwd.json");
    }

    fn chatgpt() -> ServiceInfo {
        ServiceInfo {
            id: "chatgpt",
            name: "ChatGPT",
            source: "chatgpt-web",
            file_source: "chatgpt-web-file",
            home: "https://chatgpt.com/",
            sign_in: "https://chatgpt.com/",
            verified: true,
        }
    }

    #[test]
    fn a_fetched_conversation_is_queued_under_the_service_source() {
        let temp = tempfile::tempdir().unwrap();
        let mut sink = QueueSink::new(temp.path(), "chatgpt", RedactionConfig::disabled());
        let summary = Summary {
            created: None,
            id: "c1".to_owned(),
            updated: "1".to_owned(),
            title: None,
        };

        sink.store(&chatgpt(), &summary, b"{\"mapping\":{}}")
            .unwrap();

        let file = temp
            .path()
            .join("account-sync/chatgpt/conversations/c1.json");
        assert_eq!(std::fs::read(&file).unwrap(), b"{\"mapping\":{}}");
        assert_eq!(sink.stored("c1").unwrap(), b"{\"mapping\":{}}");
        assert_eq!(sink.stored("absent"), None);
        let queue = OfflineQueue::open(&temp.path().join("queue.sqlite3")).unwrap();
        let pending = queue.pending(10).unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].source, "chatgpt-web");
    }

    #[test]
    fn a_fetched_file_is_kept_by_its_id_and_queued_unredacted_with_its_type_and_name() {
        let temp = tempfile::tempdir().unwrap();
        let masks = RedactionConfig {
            secrets: true,
            email_addresses: true,
            home_paths: false,
        };
        let mut sink = QueueSink::new(temp.path(), "chatgpt", masks);
        let file = FileRef {
            id: "file-a/b".to_owned(),
            conversation: "c1".to_owned(),
            name: Some("plot one.png".to_owned()),
            media_type: Some("image/png".to_owned()),
            size: None,
            path: None,
        };
        let bytes = [&[0x89_u8, b'P', b'N', b'G', 0xff][..], b"a@example.invalid"].concat();

        sink.store_file(
            &chatgpt(),
            &Download {
                file: &file,
                bytes: &bytes,
                content_type: Some("image/png"),
            },
        )
        .unwrap();

        let kept = temp.path().join("account-sync/chatgpt/files/file-a_b");
        assert_eq!(std::fs::read(&kept).unwrap(), bytes);
        let queue = OfflineQueue::open(&temp.path().join("queue.sqlite3")).unwrap();
        let pending = queue.pending(10).unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].source, "chatgpt-web-file");
        assert_eq!(pending[0].content_type.as_deref(), Some("image/png"));
        assert_eq!(pending[0].file_name.as_deref(), Some("plot one.png"));
        assert_eq!(pending[0].content_path(), kept.as_path());
        assert!(!pending[0].redacted);

        // A cached attachment stays local-only until the uploader acknowledges
        // this exact path. A later revision must wait for its own acknowledgement.
        use crate::account_sync::files::{FileEntry, FileStatus};
        use crate::account_sync::runner::AccountSync;
        use crate::paths::Paths;
        let sync = AccountSync::new(
            &Paths {
                home: temp.path().to_owned(),
                config_dir: temp.path().join("config"),
                data_dir: temp.path().to_owned(),
            },
            None,
        );
        let mut state = SyncState {
            connected: true,
            ..SyncState::default()
        };
        state.files.insert(
            file.id.clone(),
            FileEntry {
                file: file.clone(),
                status: FileStatus::Fetched,
            },
        );
        sink.checkpoint(&state);
        assert_eq!(sync.uploaded("chatgpt"), Some((0, 0)));
        queue
            .mark_synced(&pending[0].sha256, &pending[0].source_path)
            .unwrap();
        assert_eq!(sync.uploaded("chatgpt"), Some((0, 1)));
        sink.store_file(
            &chatgpt(),
            &Download {
                file: &file,
                bytes: b"new revision",
                content_type: Some("image/png"),
            },
        )
        .unwrap();
        assert_eq!(sync.uploaded("chatgpt"), Some((0, 0)));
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
