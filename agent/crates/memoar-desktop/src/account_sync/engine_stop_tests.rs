//! How a pass stops: an expired session, an unknown shape, a list that never
//! ends, and claude.ai's own answers. Uses the fakes in `engine_tests.rs`.

use serde_json::json;

use super::*;

#[test]
fn a_throttle_backs_off_and_doubles_each_time_in_a_row() {
    let mut fake = Fake::default();
    signed_in(&mut fake);
    fake.status(
        &format!("{LIST}?offset=0&limit=100&order=updated"),
        429,
        "slow down",
    );
    let mut state = connected();
    let clock = FakeClock::at(5);

    pass(&mut fake, &mut state, &clock, Limits::default());
    let Health::Throttled { until } = state.health else {
        panic!("expected a throttle, got {:?}", state.health);
    };
    assert_eq!(until - clock.now, chrono::Duration::minutes(15));
    assert!(!state.due(clock.now));
    assert!(state.due(until));

    pass(&mut fake, &mut state, &clock, Limits::default());
    let Health::Throttled { until } = state.health else {
        panic!("expected a throttle");
    };
    assert_eq!(until - clock.now, chrono::Duration::minutes(30));
    assert_eq!(state.strikes, 2);
}

#[test]
fn a_403_on_a_conversation_is_a_throttle_and_keeps_what_was_fetched() {
    let mut fake = Fake::default();
    signed_in(&mut fake);
    chatgpt_list(&mut fake, 0, &[("c2", "2"), ("c1", "1")], 2);
    chatgpt_conversation(&mut fake, "c2");
    fake.status("https://chatgpt.com/backend-api/conversation/c1", 403, "");
    let mut state = connected();

    let (outcome, _) = pass(&mut fake, &mut state, &FakeClock::at(5), Limits::default());

    assert_eq!(outcome.fetched, 1);
    assert!(matches!(state.health, Health::Throttled { .. }));
    assert!(state.known.contains_key("c2"));
    assert!(!state.known.contains_key("c1"));
}

#[test]
fn an_expired_session_stops_and_asks_for_sign_in() {
    let mut fake = Fake::default();
    fake.status(&format!("{LIST}?offset=0&limit=1&order=updated"), 401, "");
    let mut state = connected();
    state.known.insert("kept".into(), "1".into());

    let (outcome, kept) = pass(&mut fake, &mut state, &FakeClock::at(5), Limits::default());

    assert_eq!(outcome.fetched, 0);
    assert!(kept.stored.is_empty());
    assert_eq!(state.health, Health::NeedsSignIn);
    assert!(
        !state.due(FakeClock::at(9).now),
        "nothing runs until the person signs in"
    );
    assert_eq!(state.known.len(), 1, "what was fetched stays known");
}

#[test]
fn a_conversation_in_an_unknown_shape_is_skipped_and_tried_again() {
    let mut fake = Fake::default();
    signed_in(&mut fake);
    chatgpt_list(&mut fake, 0, &[("c2", "2"), ("c1", "1")], 2);
    chatgpt_conversation(&mut fake, "c2");
    fake.json(
        "https://chatgpt.com/backend-api/conversation/c1",
        &json!({"turns": []}),
    );
    let mut state = connected();

    let (outcome, _) = pass(&mut fake, &mut state, &FakeClock::at(5), Limits::default());

    assert_eq!(outcome.fetched, 1);
    assert_eq!(state.skipped, 1);
    assert!(!state.backfilled);
    assert_eq!(state.health, Health::Ok);
}

#[test]
fn a_list_in_an_unknown_shape_fails_the_pass_with_a_clear_reason() {
    let mut fake = Fake::default();
    signed_in(&mut fake);
    fake.json(
        &format!("{LIST}?offset=0&limit=100&order=updated"),
        &json!({"conversations": []}),
    );
    let mut state = connected();

    pass(&mut fake, &mut state, &FakeClock::at(5), Limits::default());

    assert_eq!(
        state.health,
        Health::Failed {
            message: "The service changed how it answers (the conversation list has no `items`). Update memoar".to_owned()
        }
    );
}

#[test]
fn a_service_that_ignores_the_cursor_does_not_loop() {
    let mut fake = Fake::default();
    fake.json(
        "https://claude.ai/api/organizations",
        &json!([{"uuid": "org", "capabilities": ["chat"]}]),
    );
    let fifty: Vec<_> = (0..50)
        .map(|n| json!({"uuid": format!("u{n}"), "updated_at": "2026-12-01T00:00:00Z"}))
        .collect();
    for offset in [0, 50] {
        fake.json(
            &format!("https://claude.ai/api/organizations/org/chat_conversations?limit=50&offset={offset}"),
            &json!(fifty),
        );
    }
    for n in 47..50 {
        fake.json(
            &format!("https://claude.ai/api/organizations/org/chat_conversations/u{n}?tree=True&rendering_mode=messages&render_all_tools=true"),
            &json!({"uuid": format!("u{n}"), "chat_messages": []}),
        );
    }
    let mut state = connected();
    for n in 0..47 {
        state
            .known
            .insert(format!("u{n}"), "2026-12-01T00:00:00Z".to_owned());
    }
    let mut kept = Kept::default();

    let outcome = run(
        &Claude,
        &mut fake,
        &mut state,
        &mut kept,
        &FakeClock::at(5),
        Limits::default(),
        &mut Jitter::seeded(1),
    );

    assert_eq!(outcome.fetched, 3);
    let pages = fake
        .asked
        .iter()
        .filter(|url| url.contains("chat_conversations?"))
        .count();
    assert_eq!(pages, 2);
    assert!(!state.backfilled);
}

#[test]
fn claude_reads_a_missing_session_as_signed_out() {
    let mut fake = Fake::default();
    fake.status("https://claude.ai/api/organizations", 403, "{}");
    let mut state = connected();
    let mut kept = Kept::default();

    run(
        &Claude,
        &mut fake,
        &mut state,
        &mut kept,
        &FakeClock::at(5),
        Limits::default(),
        &mut Jitter::seeded(1),
    );

    assert_eq!(state.health, Health::NeedsSignIn);
}

#[test]
fn progress_is_kept_after_every_conversation() {
    let mut fake = Fake::default();
    signed_in(&mut fake);
    chatgpt_list(&mut fake, 0, &[("c2", "2"), ("c1", "1")], 2);
    chatgpt_conversation(&mut fake, "c1");
    chatgpt_conversation(&mut fake, "c2");

    let (_, kept) = pass(
        &mut fake,
        &mut connected(),
        &FakeClock::at(5),
        Limits::default(),
    );

    // One per conversation and one at the end.
    assert_eq!(kept.checkpoints, 3);
}

#[test]
fn a_paused_or_disconnected_service_is_not_due() {
    let now = FakeClock::at(5).now;
    assert!(!SyncState::default().due(now));
    let mut state = connected();
    assert!(state.due(now));
    state.paused = true;
    assert!(!state.due(now));
}

#[test]
fn a_capped_incremental_pass_revisits_the_next_page_after_restart() {
    let mut fake = Fake::default();
    signed_in(&mut fake);
    chatgpt_list(&mut fake, 0, &[("c3", "3"), ("c2", "2")], 3);
    chatgpt_list(&mut fake, 2, &[("c1", "1")], 3);
    for id in ["c1", "c2", "c3"] {
        chatgpt_conversation(&mut fake, id);
    }
    let mut state = connected();
    state.backfilled = true;
    let limits = Limits {
        daily_cap: 2,
        ..Limits::default()
    };

    let (first, _) = pass(&mut fake, &mut state, &FakeClock::at(5), limits);
    assert_eq!(first.fetched, 2);
    assert_eq!(state.health, Health::Capped);

    let saved = serde_json::to_vec(&state).unwrap();
    let mut resumed = serde_json::from_slice(&saved).unwrap();
    let (_, kept) = pass(&mut fake, &mut resumed, &FakeClock::at(6), limits);
    assert_eq!(kept.stored.len(), 1);
    assert_eq!(kept.stored[0].0, "c1");
    assert!(resumed.backfilled);
    assert_eq!(resumed.health, Health::Ok);
}

#[test]
fn old_backfill_flags_require_one_full_listing_but_keep_the_stamps() {
    let state: SyncState = serde_json::from_value(json!({
        "connected": true, "backfilled": true, "known": {"c2": "2"}
    }))
    .unwrap();
    assert!(!state.backfilled);
    assert_eq!(state.known["c2"], "2");
}

#[test]
fn oldest_creation_is_checked_first_and_inventory_survives_restart() {
    let mut fake = Fake::default();
    let base = "https://claude.ai/api/organizations";
    fake.json(base, &json!([{"uuid":"org"}]));
    let chats = format!("{base}/org/chat_conversations");
    let first: Vec<_> = (0..50)
        .map(
            |i| json!({"uuid":format!("u{i}"),"updated_at":"2026-10-10","created_at":"2026-01-01"}),
        )
        .collect();
    fake.json(&format!("{chats}?limit=50&offset=0"), &json!(first));
    fake.json(
        &format!("{chats}?limit=50&offset=50"),
        &json!([{"uuid":"old","created_at":"2024-09-21","updated_at":"2026-10-01"}]),
    );
    for id in ["old", "u0"] {
        fake.json(
            &format!("{chats}/{id}?tree=True&rendering_mode=messages&render_all_tools=true"),
            &json!({"uuid":id,"chat_messages":[]}),
        );
    }
    let mut state = connected();
    let mut kept = Kept::default();
    for day in [5, 6] {
        let result = run(
            &Claude,
            &mut fake,
            &mut state,
            &mut kept,
            &FakeClock::at(day),
            Limits {
                daily_cap: 1,
                ..Limits::default()
            },
            &mut Jitter::seeded(2),
        );
        assert_eq!(result.fetched, 1);
        state = serde_json::from_slice(&serde_json::to_vec(&state).unwrap()).unwrap();
    }
    assert_eq!(kept.stored[0].0, "old");
    assert_eq!(kept.stored[1].0, "u0");
    assert_eq!(
        fake.asked
            .iter()
            .filter(|url| url.ends_with("offset=50"))
            .count(),
        1
    );
    assert!(!state.backfilled);
}
