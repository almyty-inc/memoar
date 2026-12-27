//! Files the service refuses, throttles, keeps on a host the web view may not
//! read, or that are too large. Uses the helpers in `files_tests.rs`.

use serde_json::json;

use super::*;
use crate::account_sync::files::MAX_FILE_BYTES;

#[test]
fn a_gone_file_is_not_fetched_and_a_refused_one_waits_and_pauses_the_files() {
    let mut fake = Fake::default();
    chatgpt_with(&mut fake, &[("file-a", 3), ("file-b", 3), ("file-c", 3)]);
    fake.status(&download_url("file-a"), 404, "");
    fake.status(&download_url("file-b"), 403, "");
    chatgpt_file(&mut fake, "file-c", b"x");
    let mut state = connected();
    let clock = FakeClock::at(5);

    let (outcome, kept) = pass(&mut fake, &mut state, &clock, Limits::default());

    assert!(matches!(
        status_of(&state, "file-a"),
        FileStatus::NotFetched { .. }
    ));
    let FileStatus::Failed { tries, retry_at } = status_of(&state, "file-b") else {
        panic!("a 403 is tried again later");
    };
    assert_eq!(tries, 1);
    assert_eq!(retry_at - clock.now, chrono::Duration::hours(1));
    // The refusal stopped this pass's downloads: file-c waits for the next.
    assert_eq!(status_of(&state, "file-c"), FileStatus::Pending);
    assert!(kept.files.is_empty());
    assert_eq!(outcome.files, 0);
    // A file refusal is not the account's: the pass still ends well.
    assert_eq!(state.health, Health::Ok);

    // Before its wait is over, file-b is not asked for again.
    let asked = fake.asked.len();
    state.backfilled = true;
    let (later, kept) = pass(&mut fake, &mut state, &FakeClock::at(5), Limits::default());
    assert_eq!(later.files, 1);
    assert_eq!(kept.files[0].1, "file-c");
    assert!(!fake.asked[asked..].contains(&download_url("file-b")));
}

#[test]
fn a_throttled_file_request_backs_the_whole_service_off() {
    let mut fake = Fake::default();
    chatgpt_with(&mut fake, &[("file-a", 3)]);
    fake.status(&download_url("file-a"), 429, "");
    let mut state = connected();

    pass(&mut fake, &mut state, &FakeClock::at(5), Limits::default());

    assert!(matches!(state.health, Health::Throttled { .. }));
    assert_eq!(status_of(&state, "file-a"), FileStatus::Pending);
    assert!(
        state.known.contains_key("c1"),
        "the conversation stays kept"
    );
}

#[test]
fn a_signed_link_the_web_view_may_not_read_is_recorded_not_guessed() {
    let mut fake = Fake::default();
    chatgpt_with(&mut fake, &[("file-a", 3)]);
    let signed = format!("{SIGNED}/file-a?sig=s");
    fake.json(&download_url("file-a"), &json!({"download_url": signed}));
    fake.status(&signed, 0, "");
    let mut state = connected();

    let (_, kept) = pass(&mut fake, &mut state, &FakeClock::at(5), Limits::default());

    assert!(kept.files.is_empty());
    let FileStatus::NotFetched { reason } = status_of(&state, "file-a") else {
        panic!("a refused cross-origin read is not fetched");
    };
    assert!(reason.contains("file host"), "{reason}");
}

#[test]
fn a_file_over_the_size_cap_is_never_requested() {
    let mut fake = Fake::default();
    chatgpt_with(&mut fake, &[("file-big", MAX_FILE_BYTES + 1)]);
    let mut state = connected();

    let (outcome, _) = pass(&mut fake, &mut state, &FakeClock::at(5), Limits::default());

    assert_eq!(outcome.requests, 3);
    assert!(matches!(
        status_of(&state, "file-big"),
        FileStatus::NotFetched { .. }
    ));
}
