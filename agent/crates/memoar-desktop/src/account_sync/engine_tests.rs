//! The sync pass against a fake ChatGPT and a fake claude.ai: no network, no
//! web view, and a clock that records its sleeps instead of sleeping.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::time::Duration;

use chrono::{DateTime, TimeZone, Utc};
use serde_json::json;

use super::*;
use crate::account_sync::chatgpt::Chatgpt;
use crate::account_sync::claude::Claude;
use crate::account_sync::service::{Request, Response, TransportError};

#[path = "files_tests.rs"]
mod files_tests;
#[path = "engine_more_services_tests.rs"]
mod more_services;
#[path = "pacing_tests.rs"]
mod pacing_tests;
#[path = "engine_stop_tests.rs"]
mod stop;
#[path = "web_services_tests.rs"]
mod web_services;

/// Answers by URL, and records every URL asked for.
#[derive(Default)]
struct Fake {
    routes: BTreeMap<String, Response>,
    asked: Vec<String>,
    headers_used: Vec<bool>,
    sent: Vec<Request>,
}

impl Fake {
    fn json(&mut self, url: &str, body: &serde_json::Value) {
        self.status(url, 200, &body.to_string());
    }

    fn status(&mut self, url: &str, status: u16, body: &str) {
        self.routes.insert(
            url.to_owned(),
            Response {
                status,
                body: body.to_owned(),
                retry_after: None,
                content_type: None,
            },
        );
    }

    /// A file, base64-encoded the way the web view returns one.
    fn file(&mut self, url: &str, bytes: &[u8], content_type: &str) {
        use base64::Engine as _;
        self.routes.insert(
            url.to_owned(),
            Response {
                status: 200,
                body: base64::engine::general_purpose::STANDARD.encode(bytes),
                retry_after: None,
                content_type: Some(content_type.to_owned()),
            },
        );
    }
}

impl Transport for Fake {
    fn send(&mut self, request: &Request) -> Result<Response, TransportError> {
        self.asked.push(request.url.clone());
        self.headers_used.push(request.headers.is_some());
        self.sent.push(request.clone());
        self.routes
            .get(&request.url)
            .cloned()
            .ok_or_else(|| TransportError::Script(format!("no route for {}", request.url)))
    }
}

struct FakeClock {
    now: DateTime<Utc>,
    slept: RefCell<Vec<Duration>>,
}

impl FakeClock {
    fn at(day: u32) -> Self {
        Self {
            now: Utc.with_ymd_and_hms(2026, 12, day, 9, 0, 0).unwrap(),
            slept: RefCell::new(Vec::new()),
        }
    }
}

impl Clock for FakeClock {
    fn now(&self) -> DateTime<Utc> {
        self.now
    }

    fn sleep(&self, duration: Duration) {
        self.slept.borrow_mut().push(duration);
    }
}

/// One file the sink was handed: source, id, bytes, media type, name.
type KeptFile = (String, String, Vec<u8>, Option<String>, Option<String>);

#[derive(Default)]
struct Kept {
    stored: Vec<(String, Vec<u8>)>,
    files: Vec<KeptFile>,
    /// Conversations already on disk, by id.
    on_disk: BTreeMap<String, Vec<u8>>,
    checkpoints: usize,
}

impl Sink for Kept {
    fn store(
        &mut self,
        service: &ServiceInfo,
        summary: &Summary,
        bytes: &[u8],
    ) -> Result<(), String> {
        assert_eq!(service.source, service.source.trim());
        self.stored.push((summary.id.clone(), bytes.to_vec()));
        Ok(())
    }

    fn store_file(
        &mut self,
        service: &ServiceInfo,
        file: &crate::account_sync::files::Download<'_>,
    ) -> Result<(), String> {
        self.files.push((
            service.file_source.to_owned(),
            file.file.id.clone(),
            file.bytes.to_vec(),
            file.content_type.map(str::to_owned),
            file.file.name.clone(),
        ));
        Ok(())
    }

    fn stored(&mut self, id: &str) -> Option<Vec<u8>> {
        self.on_disk.get(id).cloned()
    }

    fn checkpoint(&mut self, _state: &SyncState) {
        self.checkpoints += 1;
    }
}

const LIST: &str = "https://chatgpt.com/backend-api/conversations";

fn chatgpt_list(fake: &mut Fake, offset: usize, items: &[(&str, &str)], total: usize) {
    let items: Vec<_> = items
        .iter()
        .map(|(id, at)| json!({"id": id, "title": "t", "update_time": at}))
        .collect();
    fake.json(
        &format!("{LIST}?offset={offset}&limit=100&order=updated"),
        &json!({"items": items, "total": total, "limit": 100, "offset": offset}),
    );
}

fn chatgpt_conversation(fake: &mut Fake, id: &str) {
    fake.json(
        &format!("https://chatgpt.com/backend-api/conversation/{id}"),
        &json!({"conversation_id": id, "mapping": {}}),
    );
}

fn signed_in(fake: &mut Fake) {
    fake.json(
        &format!("{LIST}?offset=0&limit=1&order=updated"),
        &json!({"items": [], "total": 3}),
    );
}

fn connected() -> SyncState {
    SyncState {
        connected: true,
        ..SyncState::default()
    }
}

fn pass(
    fake: &mut Fake,
    state: &mut SyncState,
    clock: &FakeClock,
    limits: Limits,
) -> (Outcome, Kept) {
    let mut kept = Kept::default();
    let outcome = run(
        &Chatgpt,
        fake,
        state,
        &mut kept,
        clock,
        limits,
        &mut Jitter::seeded(3),
    );
    (outcome, kept)
}

#[test]
fn a_first_pass_fetches_every_conversation_and_remembers_each_stamp() {
    let mut fake = Fake::default();
    signed_in(&mut fake);
    chatgpt_list(
        &mut fake,
        0,
        &[
            ("c3", "2026-12-03"),
            ("c2", "2026-12-02"),
            ("c1", "2026-12-01"),
        ],
        3,
    );
    for id in ["c1", "c2", "c3"] {
        chatgpt_conversation(&mut fake, id);
    }
    let mut state = connected();
    let clock = FakeClock::at(5);

    let (outcome, kept) = pass(&mut fake, &mut state, &clock, Limits::default());

    assert_eq!(outcome.fetched, 3);
    assert_eq!(
        kept.stored
            .iter()
            .map(|(id, _)| id.as_str())
            .collect::<Vec<_>>(),
        ["c3", "c2", "c1"]
    );
    assert_eq!(
        state.known.get("c2").map(String::as_str),
        Some("2026-12-02")
    );
    assert!(state.backfilled);
    assert_eq!(state.health, Health::Ok);
    assert_eq!(state.last_sync_at, Some(clock.now));
    // The bytes are the service's own, unchanged.
    assert_eq!(
        kept.stored[0].1,
        json!({"conversation_id": "c3", "mapping": {}})
            .to_string()
            .into_bytes()
    );
    // Every ChatGPT request carries the header script that reads the token.
    assert!(fake.headers_used.iter().all(|used| *used));
}

#[test]
fn a_later_pass_fetches_only_what_changed_and_stops_listing_early() {
    let mut fake = Fake::default();
    signed_in(&mut fake);
    chatgpt_list(
        &mut fake,
        0,
        &[("c3", "2026-12-06"), ("c2", "2026-12-02")],
        250,
    );
    chatgpt_conversation(&mut fake, "c3");
    let mut state = connected();
    state.backfilled = true;
    state.known.insert("c3".into(), "2026-12-03".into());
    state.known.insert("c2".into(), "2026-12-02".into());
    // A second page exists but holds nothing newer, so the pass never asks.
    chatgpt_list(&mut fake, 100, &[("c1", "2026-12-01")], 250);

    let (outcome, kept) = pass(&mut fake, &mut state, &FakeClock::at(6), Limits::default());

    assert_eq!(outcome.fetched, 1);
    assert_eq!(kept.stored.len(), 1);
    assert_eq!(state.known["c3"], "2026-12-06");
    assert!(!fake.asked.iter().any(|url| url.contains("offset=100")));
}

#[test]
fn requests_are_one_at_a_time_with_a_pause_between_each() {
    let mut fake = Fake::default();
    signed_in(&mut fake);
    chatgpt_list(&mut fake, 0, &[("c2", "2"), ("c1", "1")], 2);
    chatgpt_conversation(&mut fake, "c1");
    chatgpt_conversation(&mut fake, "c2");
    let clock = FakeClock::at(5);

    let (outcome, _) = pass(&mut fake, &mut connected(), &clock, Limits::default());

    // Sign-in check, one list page and two conversations: three pauses.
    assert_eq!(outcome.requests, 4);
    let slept = clock.slept.borrow();
    assert_eq!(slept.len(), 3);
    assert!(
        slept
            .iter()
            .all(|pause| *pause >= Duration::from_secs(1) && *pause <= Duration::from_secs(3))
    );
}

#[test]
fn the_daily_allowance_stops_a_pass_and_the_next_day_resumes_it() {
    let mut fake = Fake::default();
    signed_in(&mut fake);
    chatgpt_list(&mut fake, 0, &[("c3", "3"), ("c2", "2"), ("c1", "1")], 3);
    for id in ["c1", "c2", "c3"] {
        chatgpt_conversation(&mut fake, id);
    }
    let limits = Limits {
        daily_cap: 2,
        ..Limits::default()
    };
    let mut state = connected();

    let (first, _) = pass(&mut fake, &mut state, &FakeClock::at(5), limits);
    assert_eq!(first.fetched, 2);
    assert_eq!(state.health, Health::Capped);
    assert!(!state.backfilled, "a capped pass has not seen everything");
    assert!(!state.due(FakeClock::at(5).now));
    assert!(state.due(FakeClock::at(6).now));

    let (second, kept) = pass(&mut fake, &mut state, &FakeClock::at(6), limits);
    assert_eq!(second.fetched, 1);
    assert_eq!(kept.stored[0].0, "c1");
    assert_eq!(state.health, Health::Ok);
    assert!(state.backfilled);
}

#[test]
fn claude_continued_a_month_later_updates_one_chat_only_once() {
    let mut fake = Fake::default();
    let base = "https://claude.ai/api/organizations";
    fake.json(base, &json!([{"uuid":"org"}]));
    let chats = format!("{base}/org/chat_conversations");
    fake.json(
        &format!("{chats}?limit=50&offset=0"),
        &json!([{"uuid":"same","updated_at":"2026-12-05"}]),
    );
    fake.json(
        &format!("{chats}/same?tree=True&rendering_mode=messages&render_all_tools=true"),
        &json!({"uuid":"same","chat_messages":[{"text":"first"},{"text":"continued"}]}),
    );
    let mut state = connected();
    state.backfilled = true;
    state.known.insert("same".into(), "2026-11-05".into());
    let mut kept = Kept::default();
    for (day, expected) in [(5, 1), (6, 0)] {
        let outcome = run(
            &Claude,
            &mut fake,
            &mut state,
            &mut kept,
            &FakeClock::at(day),
            Limits::default(),
            &mut Jitter::seeded(3),
        );
        assert_eq!(outcome.fetched, expected);
    }
    assert_eq!(kept.stored.len(), 1);
    assert_eq!(state.known.len(), 1);
    assert_eq!(state.known["same"], "2026-12-05");
}
