//! The settings pages' calls against a stand-in archive and scratch
//! directories, through the same functions the window calls.

mod support;

use std::time::{Duration, Instant};

use memoar_desktop::setup::receive::{Receiver, Receiving, Timing};
use memoar_desktop::setup::rules::Change;
use memoar_desktop::setup::{agents, checkup, rules, sources};
use memoar_desktop::{Credentials, Paths, State, account, server};
use support::stub;

fn signed_in() -> (tempfile::TempDir, Paths, String) {
    let endpoint = stub::serve("127.0.0.1:0");
    let temp = tempfile::tempdir().unwrap();
    let paths = Paths {
        config_dir: temp.path().join("config"),
        data_dir: temp.path().join("data"),
        home: temp.path().join("home"),
    };
    std::fs::create_dir_all(paths.home.join(".claude/projects")).unwrap();
    let credentials = Credentials::Password {
        email: "person@example.com".to_owned(),
        password: stub::PASSWORD.to_owned(),
    };
    account::sign_in(&paths, &State::default(), &endpoint, &credentials).unwrap();
    (temp, paths, endpoint)
}

#[test]
fn a_source_is_turned_off_and_on() {
    let (_temp, paths, _) = signed_in();
    let found = sources::list(&paths).unwrap();
    let claude = found.iter().find(|row| row.id == "claude-code").unwrap();
    assert!(claude.found && claude.on);

    let (rows, _) = sources::set(&paths, "claude-code", false).unwrap();
    assert!(!rows.iter().find(|row| row.id == "claude-code").unwrap().on);
    let (rows, _) = sources::set(&paths, "claude-code", true).unwrap();
    assert!(rows.iter().find(|row| row.id == "claude-code").unwrap().on);
}

#[test]
fn capture_rules_are_changed_and_read_back() {
    let (_temp, paths, _) = signed_in();
    assert_eq!(rules::read(&paths).unwrap().reach(), Some(0));

    let changed = rules::change(&paths, &Change::Reach("90d".to_owned())).unwrap();
    assert_eq!(changed.reach(), Some(1));
    let changed = rules::change(&paths, &Change::Exclude("/scratch/**".to_owned())).unwrap();
    assert_eq!(changed.exclude, vec!["/scratch/**"]);
    let changed = rules::change(&paths, &Change::Keep("/scratch/**".to_owned())).unwrap();
    assert!(changed.exclude.is_empty());
    let changed = rules::change(&paths, &Change::Reserve("3 GB".to_owned())).unwrap();
    assert_eq!(changed.min_free, Some(3_000_000_000));

    let refused = rules::change(&paths, &Change::Reserve("lots".to_owned())).unwrap_err();
    assert!(refused.contains("lots"), "{refused}");
}

#[test]
fn the_checkup_reports_every_check_in_words() {
    let (_temp, paths, _) = signed_in();
    let checkup = checkup::run_checks(&paths).unwrap();
    let reach = checkup
        .checks
        .iter()
        .find(|check| check.name == "api_reachable")
        .unwrap();
    assert_eq!(reach.title, "The archive answers");
    assert_eq!(reach.outcome, checkup::Outcome::Passed);
}

#[test]
fn a_computer_that_is_not_signed_in_is_told_to_sign_in() {
    let temp = tempfile::tempdir().unwrap();
    let paths = Paths {
        config_dir: temp.path().join("config"),
        data_dir: temp.path().join("data"),
        home: temp.path().join("home"),
    };
    assert_eq!(checkup::run_checks(&paths).unwrap_err(), "Sign in first.");
    assert_eq!(rules::read(&paths).unwrap_err(), "Sign in first.");
}

#[test]
fn agents_are_listed_and_claude_code_is_connected_and_disconnected() {
    // Integrate honours CLAUDE_CONFIG_DIR, which would point it outside the
    // scratch home. Nothing outside scratch directories is touched here.
    if std::env::var_os("CLAUDE_CONFIG_DIR").is_some() {
        eprintln!("skipped: CLAUDE_CONFIG_DIR is set");
        return;
    }
    let (temp, paths, _) = signed_in();
    let program = temp.path().join("memoar");
    std::fs::write(&program, b"").unwrap();

    let rows = agents::list(&paths, &program).unwrap();
    let claude = rows.iter().find(|row| row.id == "claude-code").unwrap();
    assert!(claude.found);
    assert_eq!(claude.link, agents::Link::NotConnected);

    let ids = vec!["claude-code".to_owned()];
    let plan = agents::plan(&paths, &program, &ids, true).unwrap();
    assert!(
        plan.files
            .iter()
            .any(|file| file.path.ends_with(".claude.json"))
    );
    assert!(
        !paths.home.join(".claude.json").exists(),
        "a plan writes nothing"
    );

    agents::apply(&paths, &program, &plan).unwrap();
    let rows = agents::list(&paths, &program).unwrap();
    let claude = rows.iter().find(|row| row.id == "claude-code").unwrap();
    assert_eq!(claude.link, agents::Link::Connected);

    let undo = agents::plan(&paths, &program, &ids, false).unwrap();
    agents::apply(&paths, &program, &undo).unwrap();
    let rows = agents::list(&paths, &program).unwrap();
    let claude = rows.iter().find(|row| row.id == "claude-code").unwrap();
    assert_eq!(claude.link, agents::Link::NotConnected);
}

fn listen(paths: &Paths) -> Result<(), memoar_cli::AppError> {
    let args = memoar_cli::ListenArgs {
        max_commands: 0,
        idle_timeout_seconds: 0,
    };
    let cli = memoar_cli::Cli {
        json: true,
        config_dir: None,
        data_dir: None,
        capture_home: None,
        command: memoar_cli::Command::Listen(args),
    };
    let runtime = memoar_cli::RuntimePaths {
        config_dir: paths.config_dir.clone(),
        data_dir: paths.data_dir.clone(),
        home: paths.home.clone(),
    };
    memoar_cli::execute(&cli, &runtime).map(|_| ())
}

fn waits_for(receiver: &Receiver, want: impl Fn(&Receiving) -> bool) -> Receiving {
    let until = Instant::now() + Duration::from_secs(10);
    while Instant::now() < until && !want(&receiver.state()) {
        std::thread::sleep(Duration::from_millis(20));
    }
    receiver.state()
}

/// Two listeners on one data directory: the first has the channel, and the
/// second says another listener has it rather than splitting it.
#[test]
fn a_second_listener_waits_for_the_first_and_says_so() {
    let (_temp, paths, _) = signed_in();
    let timing = Timing {
        idle: Duration::from_millis(200),
        ..Timing::default()
    };
    let first = Receiver::new(timing, listen);
    first.set(true, &paths);
    assert_eq!(
        waits_for(&first, |state| *state == Receiving::Listening),
        Receiving::Listening
    );
    // Long enough for the first to hold the lock on an open stream.
    std::thread::sleep(Duration::from_millis(500));

    let second = Receiver::new(timing, listen);
    second.set(true, &paths);
    let state = waits_for(&second, |state| matches!(state, Receiving::Elsewhere(_)));
    assert_eq!(state, Receiving::Elsewhere(Some(std::process::id())));
    assert!(state.words().contains("already running"));

    second.set(false, &paths);
    first.set(false, &paths);
}

#[test]
fn a_bare_host_is_found_and_signed_in_to() {
    let endpoint = stub::serve("127.0.0.1:0");
    let host = endpoint
        .trim_start_matches("http://")
        .trim_end_matches("/v1")
        .to_owned();
    let found = server::check(&host).unwrap();
    assert_eq!(found.endpoint, endpoint);
    assert_eq!(found.version, "0.5.2");

    let temp = tempfile::tempdir().unwrap();
    let paths = Paths {
        config_dir: temp.path().join("config"),
        data_dir: temp.path().join("data"),
        home: temp.path().join("home"),
    };
    let credentials = Credentials::Password {
        email: "person@example.com".to_owned(),
        password: stub::PASSWORD.to_owned(),
    };
    let status = account::sign_in(&paths, &State::default(), &host, &credentials).unwrap();
    assert_eq!(status.endpoint.as_deref(), Some(endpoint.as_str()));
}
