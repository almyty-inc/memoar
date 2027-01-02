//! Where account sync keeps a service's files on this computer:
//! `<data dir>/account-sync/<service>/` with `state.json`, the fetched
//! conversations and files, and the web view's own storage. The state itself
//! is `memoar-account-sync`'s, shared with the browser extension.
//!
//! No cookie, token or conversation text is ever written to `state.json`.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

pub use memoar_account_sync::state::{Health, SyncState};

/// Where one service's files live.
#[derive(Debug, Clone)]
pub struct ServiceDir {
    root: PathBuf,
}

impl ServiceDir {
    #[must_use]
    pub fn new(data_dir: &Path, service: &str) -> Self {
        Self {
            root: data_dir.join("account-sync").join(service),
        }
    }

    #[must_use]
    pub fn root(&self) -> &Path {
        &self.root
    }

    #[must_use]
    pub fn conversations(&self) -> PathBuf {
        self.root.join("conversations")
    }

    /// Attachment files, each named by the service's own file id.
    #[must_use]
    pub fn files(&self) -> PathBuf {
        self.root.join("files")
    }

    /// The web view's own storage: cookies, local storage, cache.
    #[must_use]
    pub fn web_data(&self) -> PathBuf {
        self.root.join("web")
    }

    fn state_file(&self) -> PathBuf {
        self.root.join("state.json")
    }

    /// The kept state, or a fresh one when there is none or it cannot be read.
    #[must_use]
    pub fn load(&self) -> SyncState {
        fs::read(self.state_file())
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    /// Writes the state through a temporary file, so a crash leaves the old one.
    ///
    /// # Errors
    /// When the directory or the file cannot be written.
    pub fn save(&self, state: &SyncState) -> std::io::Result<()> {
        fs::create_dir_all(&self.root)?;
        let bytes = serde_json::to_vec_pretty(state).map_err(std::io::Error::other)?;
        write_atomically(&self.state_file(), &bytes)
    }

    /// Deletes the stored session: the web view's cookies and storage.
    ///
    /// The fetched conversations stay. They are already in the upload queue,
    /// which reads them from here, and the archive keeps them anyway.
    ///
    /// # Errors
    /// When the directory exists and cannot be removed.
    pub fn remove_web_data(&self) -> std::io::Result<()> {
        match fs::remove_dir_all(self.web_data()) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }
}

/// Writes `bytes` to `path` through a sibling temporary file.
///
/// # Errors
/// When either file cannot be written or renamed.
pub fn write_atomically(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)?;
    let temporary = path.with_extension("partial");
    {
        let mut file = fs::File::create(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()?;
    }
    fs::rename(&temporary, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_partial_file_reads_with_defaults() {
        // The shape `agent/scripts/test-desktop.sh` seeds for the UI tests.
        let state: SyncState =
            serde_json::from_str(r#"{"connected":true,"health":{"kind":"needsSignIn"}}"#).unwrap();
        assert!(state.connected);
        assert_eq!(state.health, Health::NeedsSignIn);
        assert!(state.known.is_empty());
    }

    #[test]
    fn saves_and_loads_and_keeps_conversations_when_the_session_goes() {
        let temp = tempfile::tempdir().unwrap();
        let dir = ServiceDir::new(temp.path(), "claude");
        let mut state = SyncState {
            connected: true,
            ..SyncState::default()
        };
        state.known.insert("c".into(), "1".into());
        dir.save(&state).unwrap();
        assert_eq!(dir.load(), state);
        assert_eq!(
            ServiceDir::new(temp.path(), "none").load(),
            SyncState::default()
        );

        fs::create_dir_all(dir.web_data().join("cookies")).unwrap();
        write_atomically(&dir.conversations().join("c.json"), b"{}").unwrap();
        dir.remove_web_data().unwrap();
        dir.remove_web_data().unwrap();
        assert!(!dir.web_data().exists());
        assert!(dir.conversations().join("c.json").exists());
    }
}
