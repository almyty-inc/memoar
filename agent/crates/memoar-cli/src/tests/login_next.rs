//! The follow-up to `memoar login`: when it asks about background capture,
//! and what it does with the answer. Nothing here touches a terminal or a
//! service manager. A stand-in records what would have been.

use serde_json::{Value, json};
use std::ffi::OsString;

use super::mock::{MACHINE_ID, fixture_paths, spawn_mock_api};
use crate::args::LoginArgs;
use crate::error::AppError;
use crate::login_next::{
    Effects, INSTALL_COMMAND, Plan, Situation, follow_up, is_ci, login_and_follow_up, parse_answer,
    plan, web_app,
};

const HOSTED: &str = "https://api.memoar.dev/v1";

#[derive(Default)]
struct StandIn {
    answer: Option<bool>,
    install: Option<Result<Value, AppError>>,
    asked: Vec<String>,
    installs: usize,
}

impl Effects for StandIn {
    fn ask(&mut self, prompt: &str) -> Option<bool> {
        self.asked.push(prompt.to_owned());
        self.answer
    }

    fn install(&mut self) -> Result<Value, AppError> {
        self.installs += 1;
        self.install
            .take()
            .unwrap_or_else(|| Ok(json!({ "running": true })))
    }
}

fn interactive() -> Situation {
    Situation {
        interactive: true,
        ..Situation::default()
    }
}

#[test]
fn asks_only_a_person_at_a_terminal() {
    assert_eq!(plan(interactive()), Plan::Ask);
    let never_asked = [
        Situation {
            json: true,
            ..interactive()
        },
        Situation {
            ci: true,
            ..interactive()
        },
        Situation {
            interactive: false,
            ..interactive()
        },
    ];
    for situation in never_asked {
        assert_eq!(plan(situation), Plan::Suggest, "{situation:?}");
    }
}

#[test]
fn no_service_and_an_installed_service_skip_the_question() {
    let skipped = Situation {
        no_service: true,
        installed: true,
        ..interactive()
    };
    assert_eq!(plan(skipped), Plan::Skip);
    let installed = Situation {
        installed: true,
        ..interactive()
    };
    assert_eq!(plan(installed), Plan::AlreadyInstalled);
}

#[test]
fn reads_ci_the_way_ci_systems_set_it() {
    assert!(is_ci(Some(OsString::from("true"))));
    assert!(is_ci(Some(OsString::from("1"))));
    assert!(!is_ci(Some(OsString::from("false"))));
    assert!(!is_ci(Some(OsString::from(""))));
    assert!(!is_ci(None));
}

#[test]
fn enter_alone_means_yes() {
    assert_eq!(parse_answer("\n"), Some(true));
    assert_eq!(parse_answer("Y\n"), Some(true));
    assert_eq!(parse_answer("no"), Some(false));
    assert_eq!(parse_answer("maybe"), None);
}

#[test]
fn yes_installs_the_service_and_says_where_to_look() {
    let mut effects = StandIn {
        answer: Some(true),
        ..StandIn::default()
    };
    let outcome = follow_up(
        Plan::Ask,
        "Signed in to api.memoar.dev",
        HOSTED,
        &mut effects,
    );
    assert_eq!(effects.installs, 1);
    assert_eq!(
        effects.asked,
        ["Signed in to api.memoar.dev\nKeep capturing in the background? [Y/n] "]
    );
    assert_eq!(
        outcome.lines,
        [
            "Capturing in the background. The first sync has started.",
            "Open https://app.memoar.dev to see your sessions.",
        ]
    );
    assert_eq!(outcome.service["installed"], true);
}

#[test]
fn no_installs_nothing_and_names_the_commands() {
    let mut effects = StandIn {
        answer: Some(false),
        ..StandIn::default()
    };
    let outcome = follow_up(Plan::Ask, "Signed in", HOSTED, &mut effects);
    assert_eq!(effects.installs, 0);
    assert!(
        outcome.lines[0].contains(INSTALL_COMMAND),
        "{:?}",
        outcome.lines
    );
    assert_eq!(outcome.service["installed"], false);
}

#[test]
fn a_failed_install_does_not_fail_the_login() {
    let mut effects = StandIn {
        answer: Some(true),
        install: Some(Err(AppError::usage("launchctl refused"))),
        ..StandIn::default()
    };
    let outcome = follow_up(Plan::Ask, "Signed in", HOSTED, &mut effects);
    assert!(outcome.lines[0].contains("launchctl refused"));
    assert!(
        outcome
            .lines
            .iter()
            .any(|line| line.contains(INSTALL_COMMAND))
    );
    assert_eq!(outcome.service["installed"], false);
}

#[test]
fn without_a_terminal_it_prints_the_command_and_never_asks() {
    let mut effects = StandIn::default();
    let outcome = follow_up(Plan::Suggest, "Signed in", HOSTED, &mut effects);
    assert!(effects.asked.is_empty());
    assert_eq!(effects.installs, 0);
    assert_eq!(
        outcome.lines[0],
        "To keep capturing in the background, run: memoar service install"
    );
    assert_eq!(outcome.service["command"], INSTALL_COMMAND);
}

#[test]
fn skipping_neither_asks_nor_installs() {
    let mut effects = StandIn::default();
    let outcome = follow_up(Plan::Skip, "Signed in", HOSTED, &mut effects);
    assert!(effects.asked.is_empty());
    assert_eq!(effects.installs, 0);
    assert_eq!(
        outcome.lines,
        ["Open https://app.memoar.dev to see your sessions."]
    );
}

/// A program running `login --json` gets the command in the record and is
/// never asked, so the run cannot hang on a question.
#[test]
fn login_json_reports_the_command_instead_of_asking() {
    let (endpoint, _requests, _server) = spawn_mock_api(4, None);
    let temp = tempfile::tempdir().unwrap();
    let paths = fixture_paths(&temp);
    std::fs::create_dir_all(&paths.home).unwrap();
    let args = LoginArgs {
        endpoint: Some(endpoint),
        email: Some("person@example.com".to_owned()),
        password: Some("correct horse battery staple".to_owned()),
        token: None,
        machine_id: None,
        redact_secrets: false,
        redact_email_addresses: false,
        redact_home_paths: false,
        web: false,
        no_browser: false,
        no_service: false,
    };
    let result = login_and_follow_up(&args, true, &paths).unwrap();
    assert_eq!(result.data["machineId"], MACHINE_ID);
    assert_eq!(
        result.data["service"],
        json!({ "offered": false, "installed": false, "command": INSTALL_COMMAND })
    );
}

#[test]
fn a_self_hosted_archive_is_not_sent_to_the_hosted_web_app() {
    assert_eq!(
        web_app("https://api.memoar.dev/v1/"),
        Some("https://app.memoar.dev")
    );
    assert_eq!(web_app("https://memoar.example.test/v1"), None);
    let outcome = follow_up(
        Plan::Skip,
        "Signed in",
        "https://memoar.example.test/v1",
        &mut StandIn::default(),
    );
    assert_eq!(
        outcome.lines,
        ["Open your archive's web app to see your sessions."]
    );
}
