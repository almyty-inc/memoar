use super::*;
use crate::failure::Failure;
use crate::tally::AgentCount;

fn now() -> DateTime<Utc> {
    DateTime::parse_from_rfc3339("2026-12-07T12:00:00Z")
        .unwrap()
        .with_timezone(&Utc)
}

fn signed_in() -> Status {
    Status {
        signed_in: true,
        endpoint: Some("https://api.memoar.dev/v1".to_owned()),
        queued: Some(0),
        retrying: Some(0),
        last_sync_at: Some("2026-12-07T11:58:00Z".to_owned()),
        sources: vec!["Claude Code".to_owned(), "Codex CLI".to_owned()],
        agents: vec![
            AgentCount {
                name: "Claude Code".to_owned(),
                sessions: 117,
            },
            AgentCount {
                name: "Codex CLI".to_owned(),
                sessions: 47,
            },
        ],
        ..Status::default()
    }
}

fn snapshot(status: Status, mode: Mode) -> Snapshot {
    Snapshot {
        status: Some(status),
        mode,
        can_capture: matches!(mode, Mode::Capturing | Mode::Paused),
        has_web_app: true,
        now: now(),
        chat_status: None,
    }
}

fn line(snapshot: &Snapshot) -> (Glyph, String) {
    headline(snapshot)
}

fn find(view: &TrayView, action: Action) -> Entry {
    view.entries
        .iter()
        .find(|entry| match entry {
            Entry::Item { action: a, .. } | Entry::Check { action: a, .. } => *a == action,
            _ => false,
        })
        .cloned()
        .unwrap_or_else(|| panic!("no entry for {action:?}"))
}

fn enabled(entry: &Entry) -> bool {
    match entry {
        Entry::Item { enabled, .. } | Entry::Check { enabled, .. } => *enabled,
        _ => false,
    }
}

#[test]
fn an_idle_machine_is_up_to_date_and_says_when_it_synced() {
    let state = snapshot(signed_in(), Mode::Capturing);
    assert_eq!(
        line(&state),
        (Glyph::UpToDate, "Synced 2 minutes ago".to_owned())
    );
}

#[test]
fn a_running_capture_counts_the_files_it_moves() {
    let mut status = signed_in();
    status.queued = Some(12);
    status.retrying = Some(2);
    assert_eq!(
        line(&snapshot(status.clone(), Mode::Busy)),
        (Glyph::Syncing, "Syncing 14 files".to_owned())
    );
    assert_eq!(
        line(&snapshot(status, Mode::Capturing)),
        (Glyph::Syncing, "14 files waiting to upload".to_owned())
    );
}

#[test]
fn offline_and_failing_machines_need_attention() {
    let mut status = signed_in();
    status.queued = Some(3);
    status.last_error = Some(Failure::new(FailureKind::Unreachable, "down", "down"));
    assert_eq!(
        line(&snapshot(status.clone(), Mode::Capturing)),
        (Glyph::Attention, "Offline, 3 waiting".to_owned())
    );

    status.last_error = Some(Failure::new(FailureKind::Other, "broken", "broken"));
    assert_eq!(line(&snapshot(status, Mode::Capturing)).0, Glyph::Attention);
}

#[test]
fn a_passing_failure_is_not_an_alarm() {
    let mut status = signed_in();
    status.last_error = Some(Failure::new(FailureKind::Temporary, "busy", "busy"));
    assert_eq!(line(&snapshot(status, Mode::Capturing)).0, Glyph::UpToDate);
}

#[test]
fn signed_out_stopped_and_paused_read_differently() {
    let signed_out = snapshot(Status::default(), Mode::SignedOut);
    assert_eq!(
        line(&signed_out),
        (Glyph::Attention, "Signed out".to_owned())
    );
    assert_eq!(
        line(&snapshot(signed_in(), Mode::Stopped)).0,
        Glyph::Attention
    );
    assert_eq!(
        line(&snapshot(signed_in(), Mode::Paused)),
        (Glyph::Paused, "Paused · synced 2 minutes ago".to_owned())
    );
}

#[test]
fn loading_and_low_disk_have_their_own_lines() {
    let mut loading = snapshot(signed_in(), Mode::SignedOut);
    loading.status = None;
    assert_eq!(line(&loading), (Glyph::Syncing, "Starting".to_owned()));

    let mut status = signed_in();
    status.disk_low = Some("1 GB free".to_owned());
    assert_eq!(line(&snapshot(status, Mode::Capturing)).0, Glyph::Attention);
}

#[test]
fn the_menu_has_one_status_and_distinct_app_and_browser_actions() {
    let view = view(&snapshot(signed_in(), Mode::Capturing));

    assert_eq!(
        view.entries[..4],
        [
            Entry::Info("Synced 2 minutes ago".to_owned()),
            Entry::Separator,
            item("Open Memoar", Action::ShowWindow, true),
            item("Open archive in browser", Action::OpenWebApp, true),
        ]
    );
    assert_eq!(
        view.entries
            .iter()
            .filter(|e| matches!(e, Entry::Info(_)))
            .count(),
        1
    );
    assert_eq!(view.tooltip, "memoar: Synced 2 minutes ago");
    for action in Action::ALL {
        let entry = find(&view, action);
        assert!(enabled(&entry), "{action:?} should be available");
    }
    assert_eq!(
        view.entries.last(),
        Some(&item("Quit Memoar", Action::Quit, true))
    );
}

#[test]
fn pausing_turns_the_item_into_resume() {
    let view = view(&snapshot(signed_in(), Mode::Paused));
    assert_eq!(
        find(&view, Action::TogglePause),
        item("Resume syncing", Action::TogglePause, true)
    );
}

#[test]
fn a_signed_out_machine_can_only_show_the_window_and_quit() {
    let mut state = snapshot(Status::default(), Mode::SignedOut);
    state.has_web_app = false;
    let view = view(&state);

    assert!(!enabled(&find(&view, Action::SyncNow)));
    assert!(!enabled(&find(&view, Action::TogglePause)));
    assert!(!enabled(&find(&view, Action::OpenWebApp)));
    assert!(
        !enabled(&find(&view, Action::OpenSettings)),
        "settings wait for sign-in"
    );
    assert!(enabled(&find(&view, Action::ShowWindow)));
    assert!(enabled(&find(&view, Action::Quit)));
    assert!(
        !view
            .entries
            .iter()
            .any(|entry| matches!(entry, Entry::Info(text) if text.contains("sessions"))),
        "no agent counts before sign-in"
    );
}

#[test]
fn finding_new_sources_does_not_change_the_menu() {
    let mut status = signed_in();
    let before = view(&snapshot(status.clone(), Mode::Capturing));
    status.agents.clear();
    assert_eq!(before, view(&snapshot(status, Mode::Capturing)));
}

#[test]
fn login_preferences_do_not_appear_in_the_tray() {
    let mut state = snapshot(signed_in(), Mode::Capturing);
    let before = view(&state);
    state.status.as_mut().unwrap().cli_service = true;
    assert_eq!(view(&state), before);
    assert!(
        !before
            .entries
            .iter()
            .any(|e| matches!(e, Entry::Check { .. }))
    );
}

#[test]
fn chat_activity_replaces_the_idle_status_without_extra_rows() {
    let mut state = snapshot(signed_in(), Mode::Capturing);
    let len = view(&state).entries.len();
    state.chat_status = Some((Glyph::Syncing, "Importing chats"));
    assert_eq!(view(&state).entries.len(), len);
    assert_eq!(line(&state), (Glyph::Syncing, "Importing chats".to_owned()));
    state.chat_status = Some((Glyph::Attention, "Chat sign-in required"));
    assert_eq!(line(&state).0, Glyph::Attention);
    state.mode = Mode::SignedOut;
    assert_eq!(line(&state).1, "Signed out");
}

#[test]
fn action_ids_round_trip_and_are_never_zero() {
    for action in Action::ALL {
        assert_ne!(action.id(), 0);
        assert_eq!(Action::from_id(action.id()), Some(action));
    }
    assert_eq!(Action::from_id(0), None);
}
