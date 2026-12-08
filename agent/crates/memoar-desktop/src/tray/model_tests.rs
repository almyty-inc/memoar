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
        login: Login::Off,
        accounts: Vec::new(),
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
        (
            Glyph::UpToDate,
            "Up to date · synced 2 minutes ago".to_owned()
        )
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
fn the_menu_lists_each_agent_and_every_control() {
    let view = view(&snapshot(signed_in(), Mode::Capturing));

    assert_eq!(
        view.entries[..3],
        [
            Entry::Info("Up to date · synced 2 minutes ago".to_owned()),
            Entry::Info("Claude Code · 117 sessions".to_owned()),
            Entry::Info("Codex CLI · 47 sessions".to_owned()),
        ]
    );
    assert_eq!(view.tooltip, "memoar: Up to date · synced 2 minutes ago");
    for action in Action::ALL {
        let entry = find(&view, action);
        assert!(enabled(&entry), "{action:?} should be available");
    }
    assert_eq!(
        view.entries.last(),
        Some(&item("Quit memoar", Action::Quit, true))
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
fn agents_found_but_not_captured_are_named() {
    let mut status = signed_in();
    status.agents.clear();
    let view = view(&snapshot(status, Mode::Capturing));
    assert_eq!(
        view.entries[1],
        Entry::Info("Found Claude Code, Codex CLI, nothing captured yet".to_owned())
    );
}

#[test]
fn the_cli_service_holds_start_at_login() {
    let mut status = signed_in();
    status.cli_service = true;
    let mut state = snapshot(status, Mode::Capturing);
    let view_off = view(&state);
    assert!(!enabled(&find(&view_off, Action::ToggleStartAtLogin)));
    assert!(view_off.entries.contains(&Entry::Info(
        "The memoar service already syncs at login".to_owned()
    )));

    // Both set up: it can still be turned off.
    state.login = Login::On;
    assert_eq!(
        find(&view(&state), Action::ToggleStartAtLogin),
        Entry::Check {
            label: "Start at login".to_owned(),
            action: Action::ToggleStartAtLogin,
            checked: true,
            enabled: true,
        }
    );
}

#[test]
fn start_at_login_waits_for_its_first_read() {
    let mut state = snapshot(signed_in(), Mode::Capturing);
    state.login = Login::Unknown;
    assert!(!enabled(&find(&view(&state), Action::ToggleStartAtLogin)));
}

#[test]
fn each_connected_chat_account_has_its_line() {
    let mut state = snapshot(signed_in(), Mode::Capturing);
    state.accounts = vec![
        "ChatGPT · synced 5 minutes ago · 1,204 chats".to_owned(),
        "Claude · needs sign-in".to_owned(),
    ];
    let entries = view(&state).entries;
    for line in &state.accounts {
        assert!(entries.contains(&Entry::Info(line.clone())), "{line}");
    }
    // Signed out of the archive, the menu says only that.
    state.status = Some(Status::default());
    assert!(
        !view(&state)
            .entries
            .contains(&Entry::Info(state.accounts[1].clone()))
    );
}

#[test]
fn action_ids_round_trip_and_are_never_zero() {
    for action in Action::ALL {
        assert_ne!(action.id(), 0);
        assert_eq!(Action::from_id(action.id()), Some(action));
    }
    assert_eq!(Action::from_id(0), None);
}
