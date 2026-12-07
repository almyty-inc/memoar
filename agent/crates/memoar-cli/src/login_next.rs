//! What `memoar login` does once it has signed in: offer to keep capturing in
//! the background, and say where the sessions show up.
//!
//! A new user used to finish `login` with one line, "Signed in to ...", and no
//! word on what came next. Nothing captured until they found `memoar service
//! install` on their own. Now an interactive login asks, and anything else
//! (a script, `--json`, CI) is never asked and gets the one command instead.

use serde_json::{Value, json};
use std::ffi::OsString;
use std::io::{BufRead, IsTerminal, Write};

use crate::CommandOutput;
use crate::args::LoginArgs;
use crate::config::{RuntimePaths, load_config_optional};
use crate::error::AppError;
use crate::login::login;

/// The command that sets up background capture by hand.
pub(crate) const INSTALL_COMMAND: &str = "memoar service install";
const QUESTION: &str = "Keep capturing in the background? [Y/n] ";

/// Hosted archives, whose web app lives on its own `app.` host.
const HOSTED: [(&str, &str); 2] = [
    ("https://api.memoar.dev", "https://app.memoar.dev"),
    ("https://api.dev.memoar.dev", "https://app.dev.memoar.dev"),
];

/// What `login` does about background capture.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Plan {
    /// `--no-service`: nothing is offered.
    Skip,
    /// This configuration already has a service.
    AlreadyInstalled,
    /// Ask on the terminal.
    Ask,
    /// Never ask. Print the command instead.
    Suggest,
}

/// What `login` knows about where it runs.
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct Situation {
    pub(crate) json: bool,
    pub(crate) no_service: bool,
    /// Standard input and standard error are both a terminal.
    pub(crate) interactive: bool,
    pub(crate) ci: bool,
    pub(crate) installed: bool,
}

#[must_use]
pub(crate) fn plan(situation: Situation) -> Plan {
    if situation.no_service {
        Plan::Skip
    } else if situation.installed {
        Plan::AlreadyInstalled
    } else if situation.json || situation.ci || !situation.interactive {
        Plan::Suggest
    } else {
        Plan::Ask
    }
}

/// Whether `CI` says this runs in continuous integration.
#[must_use]
pub(crate) fn is_ci(value: Option<OsString>) -> bool {
    value.is_some_and(|value| {
        let value = value.to_string_lossy().trim().to_ascii_lowercase();
        !matches!(value.as_str(), "" | "0" | "false")
    })
}

/// A reply to the question. Enter alone means yes. `None` for anything else.
#[must_use]
pub(crate) fn parse_answer(line: &str) -> Option<bool> {
    match line.trim().to_ascii_lowercase().as_str() {
        "" | "y" | "yes" => Some(true),
        "n" | "no" => Some(false),
        _ => None,
    }
}

/// The web app for a hosted archive. A self-hosted one may serve it anywhere.
#[must_use]
pub(crate) fn web_app(endpoint: &str) -> Option<&'static str> {
    let origin = endpoint
        .trim()
        .trim_end_matches('/')
        .trim_end_matches("/v1")
        .trim_end_matches('/');
    HOSTED
        .iter()
        .find(|(api, _)| *api == origin)
        .map(|(_, app)| *app)
}

/// What the follow-up touches outside this process, so a test can stand in
/// for the terminal and the service manager.
pub(crate) trait Effects {
    /// Shows `prompt` and reads one answer. `None` when nothing can be read.
    fn ask(&mut self, prompt: &str) -> Option<bool>;
    /// Runs `memoar service install`.
    fn install(&mut self) -> Result<Value, AppError>;
}

/// What came of the follow-up: a record for `--json` and lines for a person.
#[derive(Debug, PartialEq)]
pub(crate) struct Outcome {
    pub(crate) service: Value,
    pub(crate) lines: Vec<String>,
}

/// Carries out `plan`. `signed_in` is the sentence `login` would print, shown
/// above the question so it reads in order.
pub(crate) fn follow_up(
    plan: Plan,
    signed_in: &str,
    endpoint: &str,
    effects: &mut dyn Effects,
) -> Outcome {
    let mut lines = Vec::new();
    let service = match plan {
        Plan::Skip => json!({ "offered": false, "installed": false }),
        Plan::AlreadyInstalled => {
            lines.push("Background capture is already set up.".to_owned());
            json!({ "offered": false, "installed": true })
        }
        Plan::Suggest => {
            lines.push(format!(
                "To keep capturing in the background, run: {INSTALL_COMMAND}"
            ));
            json!({ "offered": false, "installed": false, "command": INSTALL_COMMAND })
        }
        Plan::Ask => match effects.ask(&format!("{signed_in}\n{QUESTION}")) {
            Some(true) => install(effects, &mut lines),
            answer => {
                lines.push(format!(
                    "Not capturing in the background. Run memoar sync to upload now, or {INSTALL_COMMAND} later."
                ));
                json!({ "offered": true, "accepted": answer, "installed": false, "command": INSTALL_COMMAND })
            }
        },
    };
    lines.push(match web_app(endpoint) {
        Some(app) => format!("Open {app} to see your sessions."),
        None => "Open your archive's web app to see your sessions.".to_owned(),
    });
    Outcome { service, lines }
}

fn install(effects: &mut dyn Effects, lines: &mut Vec<String>) -> Value {
    match effects.install() {
        Ok(data) => {
            if data["running"] == Value::Bool(true) {
                lines.push("Capturing in the background. The first sync has started.".to_owned());
            } else {
                lines.push(format!(
                    "Background capture is installed but not running yet: {}",
                    data["detail"]
                        .as_str()
                        .unwrap_or("the service manager did not say why")
                ));
                lines.push("Run memoar service status to check on it.".to_owned());
            }
            json!({ "offered": true, "accepted": true, "installed": true, "running": data["running"] })
        }
        Err(error) => {
            lines.push(format!(
                "Could not set up background capture: {}",
                error.message
            ));
            lines.push(format!("hint: {}", error.hint));
            lines.push(format!("Run {INSTALL_COMMAND} to try again."));
            json!({ "offered": true, "accepted": true, "installed": false, "detail": error.message, "command": INSTALL_COMMAND })
        }
    }
}

/// The real terminal and service manager.
struct Live<'a> {
    paths: &'a RuntimePaths,
}

impl Effects for Live<'_> {
    fn ask(&mut self, prompt: &str) -> Option<bool> {
        let stdin = std::io::stdin();
        // Three tries at a reply that means yes or no, then it counts as no.
        for _ in 0..3 {
            let mut stderr = std::io::stderr().lock();
            let _ = write!(stderr, "{prompt}");
            let _ = stderr.flush();
            let mut line = String::new();
            match stdin.lock().read_line(&mut line) {
                Ok(0) | Err(_) => return None,
                Ok(_) => {}
            }
            if let Some(answer) = parse_answer(&line) {
                return Some(answer);
            }
        }
        None
    }

    fn install(&mut self) -> Result<Value, AppError> {
        crate::service::install_default(self.paths).map(|output| output.data)
    }
}

/// `memoar login`, then the follow-up.
pub(crate) fn login_and_follow_up(
    args: &LoginArgs,
    json: bool,
    paths: &RuntimePaths,
) -> Result<CommandOutput, AppError> {
    let mut output = login(args, json, paths)?;
    let situation = Situation {
        json,
        no_service: args.no_service,
        interactive: std::io::stdin().is_terminal() && std::io::stderr().is_terminal(),
        ci: is_ci(std::env::var_os("CI")),
        installed: crate::service::installed(paths),
    };
    let endpoint = load_config_optional(paths)
        .ok()
        .flatten()
        .map(|config| config.endpoint)
        .unwrap_or_default();
    let plan = plan(situation);
    let signed_in = output.data.as_str().map(str::to_owned).unwrap_or_default();
    let outcome = follow_up(plan, &signed_in, &endpoint, &mut Live { paths });
    output.data = merge(output.data, plan, outcome);
    Ok(output)
}

/// Adds the outcome to what `login` reported. A person who was asked has
/// already read the sign-in line above the question, so it is not repeated.
fn merge(data: Value, plan: Plan, outcome: Outcome) -> Value {
    match data {
        Value::String(text) => {
            let mut lines = if plan == Plan::Ask {
                Vec::new()
            } else {
                vec![text]
            };
            lines.extend(outcome.lines);
            Value::String(lines.join("\n"))
        }
        Value::Object(mut map) => {
            map.insert("service".to_owned(), outcome.service);
            Value::Object(map)
        }
        other => other,
    }
}
