//! The step machine as a host without a blocking transport sees it.

use chrono::{DateTime, TimeZone, Utc};

use crate::chatgpt::Chatgpt;
use crate::claude::Claude;
use crate::machine::{Action, Machine, Reply};
use crate::pacing::{Jitter, Limits};
use crate::service::{Response, TransportError};
use crate::state::{Health, SyncState};

fn now() -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 12, 1, 9, 0, 0).unwrap()
}

fn ok(body: &str) -> Reply {
    Reply::Response(Ok(Response {
        status: 200,
        body: body.to_owned(),
        retry_after: None,
        content_type: None,
    }))
}

fn connected() -> SyncState {
    SyncState {
        connected: true,
        ..SyncState::default()
    }
}

#[test]
fn asks_for_one_thing_at_a_time_and_repeats_it_until_answered() {
    let mut machine = Machine::new(
        &Claude,
        connected(),
        Limits::default(),
        Jitter::seeded(1),
        now(),
    );
    let first = machine.next(now());
    assert!(
        matches!(&first, Action::Fetch(request) if request.url == "https://claude.ai/api/organizations")
    );
    assert_eq!(machine.next(now()), first);
    machine.feed(Reply::Response(Ok(Response {
        status: 403,
        body: String::new(),
        retry_after: None,
        content_type: None,
    })));
    let Action::Checkpoint(state) = machine.next(now()) else {
        panic!("a signed-out pass saves its state");
    };
    assert_eq!(state.health, Health::NeedsSignIn);
    machine.feed(Reply::Saved);
    assert_eq!(machine.next(now()), Action::Done);
    assert_eq!(machine.next(now()), Action::Done);
    let finished = machine.finish().unwrap();
    assert_eq!(finished.outcome.requests, 1);
    assert_eq!(finished.state.health, Health::NeedsSignIn);
}

#[test]
fn waits_between_requests_and_reports_a_failed_write() {
    let list = r#"{"items":[{"id":"c0","update_time":1}],"total":1}"#;
    let mut machine = Machine::new(
        &Chatgpt,
        connected(),
        Limits::default(),
        Jitter::seeded(9),
        now(),
    );
    assert!(matches!(machine.next(now()), Action::Fetch(_)));
    machine.feed(ok(list));
    let Action::Wait(pause) = machine.next(now()) else {
        panic!("the second request waits first");
    };
    assert!(pause.as_secs() >= 1 && pause.as_secs() <= 3);
    assert!(matches!(machine.next(now()), Action::Fetch(_)));
    machine.feed(ok(list));
    assert!(matches!(machine.next(now()), Action::Wait(_)));
    assert!(
        matches!(machine.next(now()), Action::Fetch(request) if request.url.ends_with("/conversation/c0"))
    );
    machine.feed(ok(r#"{"mapping":{}}"#));
    assert!(
        matches!(machine.next(now()), Action::Store { summary, bytes } if summary.id == "c0" && bytes == br#"{"mapping":{}}"#)
    );
    machine.feed(Reply::Kept(Err("disk full".to_owned())));
    let Action::Checkpoint(state) = machine.next(now()) else {
        panic!("the failed pass saves its state");
    };
    assert_eq!(
        state.health,
        Health::Failed {
            message: "Could not keep a conversation: disk full".to_owned()
        }
    );
}

#[test]
fn an_adapter_is_suspended_at_its_second_request_and_resumed_with_both_answers() {
    // ChatGPT reads the signed link, then the file: two requests in one call.
    let mut state = connected();
    state.files_indexed = true;
    state.files_rules = 9;
    state.files.insert(
        "file-1".to_owned(),
        crate::files::FileEntry {
            file: crate::files::FileRef {
                id: "file-1".to_owned(),
                conversation: "c0".to_owned(),
                name: None,
                media_type: None,
                size: None,
                path: None,
            },
            status: crate::files::FileStatus::Pending,
        },
    );
    let mut machine = Machine::new(&Chatgpt, state, Limits::default(), Jitter::seeded(2), now());
    let mut urls = Vec::new();
    loop {
        match machine.next(now()) {
            Action::Fetch(request) => {
                urls.push(request.url.clone());
                let reply = if request.url.contains("limit=") {
                    ok(r#"{"items":[],"total":0}"#)
                } else if request.url.contains("/files/download/") {
                    ok(r#"{"download_url":"https://files.example.test/x"}"#)
                } else {
                    Reply::Response(Err(TransportError::Timeout))
                };
                machine.feed(reply);
            }
            Action::Wait(_) => {}
            Action::Checkpoint(_) => machine.feed(Reply::Saved),
            Action::Done => break,
            other => panic!("unexpected {other:?}"),
        }
    }
    assert_eq!(
        urls.iter()
            .filter(|url| url.contains("/files/download/"))
            .count(),
        1
    );
    assert_eq!(
        urls.last().map(String::as_str),
        Some("https://files.example.test/x")
    );
    let finished = machine.finish().unwrap();
    assert!(matches!(
        finished.state.files["file-1"].status,
        crate::files::FileStatus::Failed { tries: 1, .. }
    ));
}

/// An adapter whose requests differ on every run, as Gemini's clock-derived
/// `_reqid` does, and which reads pages until one says it is the last.
struct Paging;

static RUNS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

static PAGING: crate::service::ServiceInfo = crate::service::ServiceInfo {
    id: "paging",
    name: "Paging",
    source: "paging-web",
    file_source: "paging-web-file",
    home: "https://paging.invalid/",
    sign_in: "https://paging.invalid/",
    verified: false,
};

impl crate::service::Service for Paging {
    fn info(&self) -> &'static crate::service::ServiceInfo {
        &PAGING
    }
    fn account(
        &self,
        _: &mut dyn crate::service::Transport,
    ) -> Result<crate::service::Account, crate::service::SyncError> {
        Ok(crate::service::Account::default())
    }
    fn list(
        &self,
        _: &mut dyn crate::service::Transport,
        _: &crate::service::Account,
        _: Option<&str>,
    ) -> Result<crate::service::Page, crate::service::SyncError> {
        Ok(crate::service::Page {
            items: vec![crate::service::Summary {
                created: None,
                id: "p".to_owned(),
                updated: "1".to_owned(),
                title: None,
            }],
            next: None,
        })
    }
    fn fetch(
        &self,
        transport: &mut dyn crate::service::Transport,
        _: &crate::service::Account,
        _: &crate::service::Summary,
    ) -> Result<Vec<u8>, crate::service::SyncError> {
        let run = RUNS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let mut pages = Vec::new();
        for page in 0.. {
            let url = format!("https://paging.invalid/page/{page}?reqid={run}");
            let body =
                crate::service::checked(transport.send(&crate::service::Request::get(url))?)?.body;
            pages.push(body.clone());
            if body == "last" {
                break;
            }
        }
        Ok(pages.join(",").into_bytes())
    }
}

#[test]
fn answers_replay_by_position_when_an_adapter_builds_its_requests_differently_each_run() {
    let mut machine = Machine::new(
        &Paging,
        connected(),
        Limits::default(),
        Jitter::seeded(4),
        now(),
    );
    let mut pages = 0;
    let stored = loop {
        match machine.next(now()) {
            Action::Fetch(request) if request.url.contains("/page/") => {
                pages += 1;
                machine.feed(ok(if pages == 3 { "last" } else { "more" }));
            }
            Action::Store { bytes, .. } => break bytes,
            Action::Wait(_) => {}
            other => panic!("unexpected {other:?}"),
        }
    };
    assert_eq!(pages, 3);
    assert_eq!(stored, b"more,more,last");
}
