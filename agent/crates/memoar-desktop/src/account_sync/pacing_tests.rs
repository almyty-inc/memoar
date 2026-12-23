//! Time and pagination regressions with no live account traffic.
use super::*;

fn backlog(fake: &mut Fake, offset: usize, total: usize) {
    let ids: Vec<_> = (0..30).map(|n| format!("id{n}")).collect();
    let items: Vec<_> = ids.iter().map(|id| (id.as_str(), "1")).collect();
    chatgpt_list(fake, offset, &items, total);
    for id in ids {
        chatgpt_conversation(fake, &id);
    }
}

#[test]
fn restart_and_manual_sync_cannot_spend_tomorrows_credits() {
    let mut fake = Fake::default();
    signed_in(&mut fake);
    backlog(&mut fake, 0, 900);
    let mut state = connected();
    let mut clock = FakeClock::at(5);
    let limits = Limits::default();
    let (first, _) = pass(&mut fake, &mut state, &clock, limits);
    assert_eq!(first.fetched, 12);
    assert_eq!(first.requests, 14, "no need to read the next 870 entries");
    assert!(!state.backfilled);
    let mut saved: SyncState =
        serde_json::from_slice(&serde_json::to_vec(&state).unwrap()).unwrap();
    assert!(!saved.due(clock.now));
    assert_eq!(pass(&mut fake, &mut saved, &clock, limits).0.requests, 0);
    clock.now += chrono::Duration::minutes(30);
    assert!(saved.due(clock.now));
    let (next, kept) = pass(&mut fake, &mut saved, &clock, limits);
    assert_eq!(next.fetched, 8);
    assert_eq!(kept.stored[0].0, "id12");
    assert_eq!(saved.fetched_today, 20);
}

#[test]
fn stable_prefix_is_skipped_but_a_new_head_takes_priority() {
    let mut fake = Fake::default();
    signed_in(&mut fake);
    chatgpt_list(&mut fake, 0, &[("a", "1")], 32);
    chatgpt_list(&mut fake, 1, &[("b", "1")], 32);
    backlog(&mut fake, 2, 32);
    let mut state = connected();
    state.known.insert("a".into(), "1".into());
    state.known.insert("b".into(), "1".into());
    let mut clock = FakeClock::at(5);
    let limits = Limits::default();
    assert_eq!(pass(&mut fake, &mut state, &clock, limits).0.requests, 16);
    assert_eq!(state.resume, Some(("a".to_owned(), 2)));
    clock.now += chrono::Duration::minutes(30);
    let (next, _) = pass(&mut fake, &mut state, &clock, limits);
    assert_eq!(next.requests, 11);
    assert_eq!(next.fetched, 8);
    chatgpt_list(&mut fake, 0, &[("new", "2")], 32);
    chatgpt_conversation(&mut fake, "new");
    clock.now += chrono::Duration::minutes(30);
    let (_, kept) = pass(&mut fake, &mut state, &clock, limits);
    assert_eq!(kept.stored[0].0, "new");
    clock.now += chrono::Duration::minutes(30);
    pass(&mut fake, &mut state, &clock, limits);
    assert!(state.backfilled);
    assert_eq!(state.known.len(), 33);
}

#[test]
fn a_throttle_reduces_the_batch_and_slows_requests_then_recovers() {
    let mut fake = Fake::default();
    signed_in(&mut fake);
    backlog(&mut fake, 0, 30);
    let mut state = connected();
    let mut clock = FakeClock::at(5);
    let limits = Limits::default();
    for _ in 0..2 {
        state.health = throttle(&mut state, clock.now, limits, None);
    }
    clock.now += chrono::Duration::minutes(30);
    let (result, _) = pass(&mut fake, &mut state, &clock, limits);
    assert_eq!(result.fetched, 3);
    assert!(
        clock
            .slept
            .borrow()
            .iter()
            .all(|d| *d >= Duration::from_secs(4))
    );
    assert_eq!(state.slowdown, 1);
    clock.now += chrono::Duration::minutes(30);
    assert_eq!(pass(&mut fake, &mut state, &clock, limits).0.fetched, 6);
    assert_eq!(state.slowdown, 0);
}

#[test]
fn a_batch_of_unreadable_chats_cannot_starve_the_next_batch() {
    let mut fake = Fake::default();
    signed_in(&mut fake);
    backlog(&mut fake, 0, 30);
    for n in 0..12 {
        fake.json(
            &format!("https://chatgpt.com/backend-api/conversation/id{n}"),
            &json!({}),
        );
    }
    let mut state = connected();
    let mut clock = FakeClock::at(5);
    let limits = Limits::default();
    pass(&mut fake, &mut state, &clock, limits);
    assert_eq!(state.skipped, 12);
    clock.now += chrono::Duration::minutes(30);
    let (result, kept) = pass(&mut fake, &mut state, &clock, limits);
    assert_eq!(result.fetched, 8);
    assert_eq!(kept.stored[0].0, "id12");
    assert!(!state.backfilled);
}

#[test]
fn full_day_keeps_capacity_for_evening_changes_and_checks_gaps_after_jumps() {
    let mut fake = Fake::default();
    signed_in(&mut fake);
    let ids: Vec<_> = (0..401).map(|i| format!("chat{i}")).collect();
    for (n, page) in ids.chunks(100).enumerate() {
        let items: Vec<_> = page.iter().map(|id| (id.as_str(), "1")).collect();
        chatgpt_list(&mut fake, n * 100, &items, ids.len());
    }
    for id in ids {
        chatgpt_conversation(&mut fake, &id);
    }
    let mut clock = FakeClock::at(5);
    clock.now -= chrono::Duration::hours(9);
    let limits = Limits::default();
    let mut state = connected();
    for half_hour in 0..48 {
        assert!(state.due(clock.now));
        let (batch, _) = pass(&mut fake, &mut state, &clock, limits);
        assert!(batch.fetched <= 12);
        if half_hour == 35 {
            assert!(state.fetched_today <= 305);
        }
        clock.now += chrono::Duration::minutes(30);
    }
    assert_eq!(state.fetched_today, 400);
    assert_eq!(state.health, Health::Capped);
    assert!(state.due(clock.now));
    pass(&mut fake, &mut state, &clock, limits);
    assert_eq!(state.fetched_today, 1);
    assert!(!state.backfilled);
    clock.now += chrono::Duration::minutes(30);
    let (check, _) = pass(&mut fake, &mut state, &clock, limits);
    assert_eq!(check.fetched, 0);
    assert_eq!(state.known.len(), 401);
    assert!(state.backfilled);
}
