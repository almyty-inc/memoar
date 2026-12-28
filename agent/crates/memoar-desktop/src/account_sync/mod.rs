//! Account sync: conversations from a person's own chat accounts (ChatGPT,
//! Claude, and unverified Gemini, Microsoft Copilot, Microsoft 365 Copilot,
//! Perplexity, Grok, Le Chat, DeepSeek, Qwen, Kimi and Z.ai) into the archive,
//! without exports.
//!
//! The person signs in to the service in a small native window holding the
//! platform's own web view ([`web`]). Sync then asks the same endpoints the
//! site's own UI asks, from inside that signed-in web view: the list of
//! conversations, then each one that changed since the last pass. It goes one
//! request at a time, a few seconds apart, within a daily allowance, and backs
//! off when the service asks ([`pacing`]). Each conversation is written as the
//! service sent it and queued under the service's source id ([`sink`]), and
//! the next capture uploads it like any session file. The files its messages
//! attach are fetched from what the conversations leave of the allowance and
//! queued under `<source>-file` ([`file_pass`]).
//!
//! A service is one file implementing [`service::Service`]. The pass, the
//! state, the web view, the queue and the status line are shared. Adding one
//! is the checklist in `docs/account-sync.md`.
//!
//! Opt-in per service, paused or disconnected per service. Disconnecting
//! deletes the stored session. No cookie or token is read into the app,
//! written to its files, logged or uploaded.

pub mod chatgpt;
pub mod claude;
pub(crate) mod control;
pub mod copilot;
pub mod deepseek;
pub mod engine;
pub mod file_pass;
pub mod files;
pub mod gemini;
pub mod grok;
mod inventory;
pub mod kimi;
pub mod lechat;
pub mod m365copilot;
pub mod pacing;
pub mod perplexity;
pub mod qwen;
pub mod runner;
pub mod service;
pub mod sink;
pub mod state;
pub mod status;
pub mod web;
pub mod zai;

use std::time::Duration;

use service::Service;

/// How often a connected service is read again.
pub const PASS_INTERVAL: Duration = Duration::from_secs(30 * 60);

static SERVICES: [&dyn Service; 12] = [
    &chatgpt::Chatgpt,
    &claude::Claude,
    &gemini::Gemini,
    &copilot::Copilot,
    &m365copilot::M365Copilot,
    &perplexity::Perplexity,
    &grok::Grok,
    &lechat::Lechat,
    &deepseek::Deepseek,
    &qwen::Qwen,
    &kimi::Kimi,
    &zai::Zai,
];

/// Every service account sync can read, in the order the page lists them.
#[must_use]
pub fn services() -> &'static [&'static dyn Service] {
    &SERVICES
}

#[must_use]
pub fn by_id(id: &str) -> Option<&'static dyn Service> {
    SERVICES
        .iter()
        .copied()
        .find(|service| service.info().id == id)
}

/// Whether `source` is a service's conversations or files rather than an
/// agent's sessions, so agent counts leave it out.
#[must_use]
pub fn is_account_source(source: &str) -> bool {
    SERVICES.iter().any(|service| {
        let info = service.info();
        info.source == source || info.file_source == source
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_service_has_its_own_id_source_and_https_pages() {
        let mut ids: Vec<_> = services().iter().map(|s| s.info().id).collect();
        let mut sources: Vec<_> = services().iter().map(|s| s.info().source).collect();
        ids.dedup();
        sources.dedup();
        assert_eq!(ids.len(), services().len());
        assert_eq!(sources.len(), services().len());
        for service in services() {
            let info = service.info();
            assert!(info.source.ends_with("-web"), "{}", info.source);
            assert_eq!(info.file_source, format!("{}-file", info.source));
            assert!(info.home.starts_with("https://"));
            assert!(info.sign_in.starts_with("https://"));
            assert_eq!(by_id(info.id).map(|s| s.info().name), Some(info.name));
            assert!(is_account_source(info.source));
            assert!(is_account_source(info.file_source));
        }
        assert!(!is_account_source("claude-code"));
    }

    #[test]
    fn services_not_checked_against_a_real_account_say_so() {
        for id in ["chatgpt", "claude"] {
            assert!(by_id(id).is_some_and(|s| s.info().verified), "{id}");
        }
        for id in [
            "gemini",
            "copilot",
            "m365copilot",
            "perplexity",
            "grok",
            "lechat",
            "deepseek",
            "qwen",
            "kimi",
            "zai",
        ] {
            assert!(by_id(id).is_some_and(|s| !s.info().verified), "{id}");
        }
    }
}
