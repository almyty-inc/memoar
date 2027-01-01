//! Chat account commands. Only Desktop owns the browser profile and runs imports.
//! Commands never contain URLs, credentials or conversation contents.
use crate::config::{atomic_replace, authenticated_config};
use crate::error::map_queue_error;
use crate::{AppError, CommandOutput, RuntimePaths};
use clap::{Subcommand, ValueEnum};
use memoar_daemon::OfflineQueue;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs;
use std::path::PathBuf;
use std::time::Duration;
use uuid::Uuid;

#[derive(Debug, Subcommand)]
pub enum ChatCommand {
    /// Show saved and uploaded chat counts and provider limits.
    Status,
    /// Sign in using the local Memoar window.
    Connect { provider: Provider },
    /// Request a sync, respecting provider limits.
    Sync {
        provider: Provider,
        /// Try this pending attachment first within the regular download allowance.
        #[arg(long)]
        file_id: Option<String>,
    },
    /// Stop automatic imports.
    Pause { provider: Provider },
    /// Resume automatic imports.
    Resume { provider: Provider },
    /// Disconnect and remove the local browser session.
    Disconnect { provider: Provider },
}

#[derive(Debug, Clone, Copy, ValueEnum, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Chatgpt,
    Claude,
    /// Not yet checked against a real account.
    Gemini,
    /// Microsoft Copilot. Not yet checked against a real account.
    Copilot,
    /// Microsoft 365 Copilot. Not yet checked against a real account.
    M365copilot,
    /// Not yet checked against a real account.
    Perplexity,
    /// Not yet checked against a real account.
    Grok,
    /// Le Chat. Not yet checked against a real account.
    Lechat,
    /// Not yet checked against a real account.
    Deepseek,
    /// Not yet checked against a real account.
    Qwen,
    /// Not yet checked against a real account.
    Kimi,
    /// Z.ai. Not yet checked against a real account.
    Zai,
}

impl Provider {
    /// Every provider, in the order Desktop lists them.
    pub const ALL: [Self; 12] = [
        Self::Chatgpt,
        Self::Claude,
        Self::Gemini,
        Self::Copilot,
        Self::M365copilot,
        Self::Perplexity,
        Self::Grok,
        Self::Lechat,
        Self::Deepseek,
        Self::Qwen,
        Self::Kimi,
        Self::Zai,
    ];

    #[must_use]
    pub fn id(self) -> &'static str {
        match self {
            Self::Chatgpt => "chatgpt",
            Self::Claude => "claude",
            Self::Gemini => "gemini",
            Self::Copilot => "copilot",
            Self::M365copilot => "m365copilot",
            Self::Perplexity => "perplexity",
            Self::Grok => "grok",
            Self::Lechat => "lechat",
            Self::Deepseek => "deepseek",
            Self::Qwen => "qwen",
            Self::Kimi => "kimi",
            Self::Zai => "zai",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Connect,
    Sync,
    SyncFile,
    Pause,
    Resume,
    Disconnect,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Reply {
    Started,
    Busy,
    SignInRequired,
    Paused,
    Waiting,
    AlreadyConnected,
    Unchanged,
    Unavailable,
}

/// Maps a provider's opaque conversation ID to the same filename as the writer.
#[must_use]
pub fn file_name(id: &str) -> String {
    format!("{}.json", stored_file_name(id))
}

/// The same safe basename for attachment capture and progress reports.
#[must_use]
pub fn stored_file_name(id: &str) -> String {
    id.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

fn attachment_counts(
    state: &Value,
    dir: &std::path::Path,
    acked: Option<&std::collections::HashSet<String>>,
) -> Value {
    let mut saved = 0_usize;
    let mut uploaded = 0_usize;
    let mut pending = 0_usize;
    let mut retrying = 0_usize;
    let mut skipped = 0_usize;
    for (key, entry) in state["files"]
        .as_object()
        .into_iter()
        .flat_map(|items| items.iter())
    {
        match entry["status"]["kind"].as_str() {
            Some("fetched") => {
                saved += 1;
                let id = entry["id"].as_str().unwrap_or(key);
                let path = dir.join("files").join(stored_file_name(id));
                if acked.is_some_and(|paths| paths.contains(path.to_string_lossy().as_ref())) {
                    uploaded += 1;
                }
            }
            Some("failed") => retrying += 1,
            Some("notFetched") => skipped += 1,
            _ => pending += 1,
        }
    }
    json!({"total":saved+pending+retrying+skipped,"saved":saved,"uploaded":acked.map(|_|uploaded),"pending":pending,"retrying":retrying,"skipped":skipped})
}

pub(crate) fn summary(paths: &RuntimePaths, queue: &OfflineQueue) -> Value {
    let accounts=Provider::ALL.map(|provider|{
        let id=provider.id();
        let dir=paths.data_dir.join("account-sync").join(id);
        let state:Value=match fs::read(dir.join("state.json")) {
            Ok(bytes)=>serde_json::from_slice(&bytes).unwrap_or(Value::Null),
            Err(e) if e.kind()==std::io::ErrorKind::NotFound=>return json!({"id":id,"connected":false}),
            Err(_)=>Value::Null,
        };
        if !state.is_object(){return json!({"id":id,"status":"unavailable"});}
        let known=state["known"].as_object();
        let uploaded=queue.uploaded_paths(&format!("{id}-web")).ok().map(|acked|{
            known.into_iter().flat_map(|m|m.keys()).filter(|key|{
                let path=dir.join("conversations").join(file_name(key));
                acked.contains(path.to_string_lossy().as_ref())
            }).count()
        });
        let files=attachment_counts(&state,&dir,queue.uploaded_paths(&format!("{id}-web-file")).ok().as_ref());
        json!({"id":id,"files":files,"connected":state["connected"],"paused":state["paused"],
            "saved":known.map_or(0,serde_json::Map::len),"uploaded":uploaded,
            "status":state["health"]["kind"],"lastSyncAt":state["lastSyncAt"],
            "listingComplete":state["listingComplete"],"retryAt":state["health"]["until"].as_str().or(state["retryAt"].as_str()),
            "nextSlot":state["nextSlot"],"fetchedToday":state["fetchedToday"],"day":state["day"]})
    });
    json!(accounts)
}

const TTL: Duration = Duration::from_secs(20);

#[derive(Serialize, Deserialize)]
pub struct Request {
    pub provider: Provider,
    pub action: Action,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_id: Option<String>,
    machine: String,
    #[serde(skip)]
    reply: PathBuf,
}

impl Request {
    /// Acknowledge scheduling, never claim the remote operation succeeded.
    pub fn respond(self, reply: Reply) {
        if let Ok(bytes) = serde_json::to_vec(&reply) {
            let _ = atomic_replace(&self.reply, &bytes, 0o600);
        }
    }
}

fn control(paths: &RuntimePaths) -> PathBuf {
    paths.data_dir.join("account-sync/control")
}

/// Only accept short-lived requests for this installation. Atomic claim prevents
/// two windows from running the same command. No client-supplied response paths.
#[must_use]
pub fn take_requests(paths: &RuntimePaths) -> Vec<Request> {
    let dir = control(paths);
    let Ok(items) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    items
        .flatten()
        .filter_map(|item| {
            let file = item.path();
            let suffix = file.extension()?.to_str()?;
            if !matches!(suffix, "request" | "reply" | "claimed") {
                return None;
            }
            let id = Uuid::parse_str(file.file_stem()?.to_str()?).ok()?;
            let meta = item.metadata().ok()?;
            if !meta.is_file() || meta.len() > 1024 {
                return None;
            }
            if meta.modified().ok()?.elapsed().ok()? > TTL {
                let _ = fs::remove_file(file);
                return None;
            }
            if suffix != "request" {
                return None;
            }
            let claim = dir.join(format!("{id}.claimed"));
            fs::rename(&file, &claim).ok()?;
            let bytes = fs::read(&claim);
            let _ = fs::remove_file(claim);
            let mut req: Request = serde_json::from_slice(&bytes.ok()?).ok()?;
            if req.machine != authenticated_config(paths).ok()?.0.machine_id {
                return None;
            }
            req.reply = dir.join(format!("{id}.reply"));
            Some(req)
        })
        .collect()
}

#[cfg(target_os = "macos")]
fn launch_desktop() {
    for root in std::env::var_os("HOME")
        .map(PathBuf::from)
        .into_iter()
        .chain([PathBuf::from("/")])
    {
        let app = root.join("Applications/Memoar.app");
        if app.is_dir() {
            let _ = std::process::Command::new("/usr/bin/open")
                .args(["-g", "-a"])
                .arg(app)
                .status();
            break;
        }
    }
}

pub(crate) fn execute(cmd: &ChatCommand, paths: &RuntimePaths) -> Result<CommandOutput, AppError> {
    let (config, _) = authenticated_config(paths)?;
    let (provider, action) = match *cmd {
        ChatCommand::Status => {
            let queue = OfflineQueue::open(&paths.queue_file()).map_err(map_queue_error)?;
            return Ok(CommandOutput {
                command: "chats status".into(),
                data: json!({"items":summary(paths,&queue)}),
            });
        }
        ChatCommand::Connect { provider } => (provider, Action::Connect),
        ChatCommand::Sync {
            provider,
            file_id: Some(_),
        } => (provider, Action::SyncFile),
        ChatCommand::Sync {
            provider,
            file_id: None,
        } => (provider, Action::Sync),
        ChatCommand::Pause { provider } => (provider, Action::Pause),
        ChatCommand::Resume { provider } => (provider, Action::Resume),
        ChatCommand::Disconnect { provider } => (provider, Action::Disconnect),
    };
    let id = Uuid::now_v7();
    let dir = control(paths);
    let request = dir.join(format!("{id}.request"));
    let reply = dir.join(format!("{id}.reply"));
    let file_id = match cmd {
        ChatCommand::Sync {
            file_id: Some(file),
            ..
        } => {
            if file.is_empty()
                || file.len() > 256
                || file.contains("://")
                || file.chars().any(char::is_control)
            {
                return Err(AppError::usage(
                    "Use a pending attachment ID, up to 256 bytes.",
                ));
            }
            Some(file.clone())
        }
        _ => None,
    };
    let message = Request {
        file_id,
        provider,
        action,
        machine: config.machine_id,
        reply: reply.clone(),
    };
    let bytes = serde_json::to_vec(&message).map_err(|e| AppError::internal(e.to_string()))?;
    atomic_replace(&request, &bytes, 0o600)?;
    for tick in 0..150 {
        #[cfg(target_os = "macos")]
        if tick == 18 {
            launch_desktop();
        }
        #[cfg(not(target_os = "macos"))]
        let _ = tick;
        if let Ok(bytes) = fs::read(&reply) {
            let _ = fs::remove_file(&reply);
            let result: Reply =
                serde_json::from_slice(&bytes).map_err(|e| AppError::internal(e.to_string()))?;
            let action = if matches!(action, Action::SyncFile) {
                json!("sync")
            } else {
                json!(action)
            };
            return Ok(CommandOutput {
                command: format!("chats {}", action.as_str().unwrap_or_default()),
                data: json!({"provider":provider,"result":result,"check":"memoar chats status"}),
            });
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let _ = fs::remove_file(request);
    Err(AppError::timed_out(
        "Memoar Desktop did not respond.",
        "Open the current Memoar Desktop app with the same profile and retry.",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::mock::configured_paths;

    #[test]
    fn one_desktop_claims_a_request_and_the_cli_gets_its_reply() {
        let tmp = tempfile::tempdir().unwrap();
        let paths = configured_paths(&tmp, "http://127.0.0.1:1");
        std::thread::scope(|scope| {
            let task = scope.spawn(|| {
                execute(
                    &ChatCommand::Connect {
                        provider: Provider::Claude,
                    },
                    &paths,
                )
            });
            // Wait for the worker to publish the request within the CLI's reply
            // window. A fixed one-second sleep budget races slow test hosts.
            let deadline = std::time::Instant::now() + Duration::from_secs(15);
            let request = std::iter::from_fn(|| {
                (std::time::Instant::now() < deadline && !task.is_finished()).then_some(())
            })
            .find_map(|_| {
                std::thread::sleep(Duration::from_millis(10));
                take_requests(&paths).pop()
            })
            .expect("CLI worker did not publish its request");
            assert!(matches!(request.provider, Provider::Claude));
            assert!(matches!(request.action, Action::Connect));
            assert!(take_requests(&paths).is_empty());
            request.respond(Reply::Started);
            assert_eq!(task.join().unwrap().unwrap().data["result"], "started");
        });
    }

    #[test]
    fn file_summary_separates_local_from_uploaded_without_exposing_file_ids() {
        let state = json!({"files":{"private/a":{"status":{"kind":"fetched"}},"b":{"status":{"kind":"pending"}},"c":{"status":{"kind":"notFetched"}},"d":{"status":{"kind":"failed"}}}});
        let dir = PathBuf::from("provider");
        assert!(attachment_counts(&state, &dir, None)["uploaded"].is_null());
        let acked = std::collections::HashSet::from([dir
            .join("files")
            .join("private_a")
            .to_string_lossy()
            .into_owned()]);
        assert_eq!(
            attachment_counts(&state, &dir, Some(&acked)),
            json!({"total":4,"saved":1,"uploaded":1,"pending":1,"retrying":1,"skipped":1})
        );
    }

    #[test]
    fn chat_status_omits_transcripts_ids_and_failure_details() {
        let tmp = tempfile::tempdir().unwrap();
        let paths = configured_paths(&tmp, "http://127.0.0.1:1");
        // Joined one segment at a time, as `summary` does: "a/b" stays a
        // literal slash on Windows and never matches the path it builds.
        let dir = paths.data_dir.join("account-sync").join("claude");
        let chat = dir.join("conversations").join("private-id.json");
        atomic_replace(&chat, b"{}", 0o600).unwrap();
        atomic_replace(&dir.join("state.json"),br#"{"connected":true,"known":{"private-id":"stamp"},"health":{"kind":"failed","message":"private-error"}}"#,0o600).unwrap();
        let queue = OfflineQueue::open(&paths.queue_file()).unwrap();
        let row = queue.enqueue("claude-web", &chat).unwrap();
        assert_eq!(summary(&paths, &queue)[1]["uploaded"], 0);
        queue.mark_synced(&row.sha256, &row.source_path).unwrap();
        let report = execute(&ChatCommand::Status, &paths).unwrap().data;
        assert_eq!(report["items"][1]["uploaded"], 1);
        assert_eq!(report["items"][1]["saved"], 1);
        assert!(!report.to_string().contains("private-"));
    }
}
