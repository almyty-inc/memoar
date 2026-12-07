//! What a person sets up on this computer, through the CLI's own commands.
//!
//! Each part reads or changes one thing the CLI does: which agents have
//! memoar's MCP server and skill (`memoar integrate`), which stores are
//! captured (`memoar sources`), what capture takes (`memoar policy`), whether
//! this computer receives sessions sent to it (`memoar listen`), and whether
//! everything works (`memoar doctor`). Every call goes through
//! `memoar_cli::execute`, so the app and the CLI cannot disagree.
//!
//! Nothing here touches the UI. Each function blocks on disk or network and
//! returns a view model the settings pages draw.

pub mod agents;
pub mod checkup;
pub mod program;
pub mod receive;
pub mod rules;
pub mod sources;

use memoar_cli::{AppError, Command, EXIT_NOT_INITIALIZED};
use serde_json::Value;

use crate::paths::{Paths, base_cli};

/// Runs one CLI command against this app's directories.
pub(crate) fn run(paths: &Paths, command: Command) -> Result<Value, AppError> {
    memoar_cli::execute(&base_cli(command), &paths.runtime()).map(|output| output.data)
}

/// A CLI failure as a sentence for the window.
///
/// The CLI's hints name its own commands. Where the window has its own way
/// to do the same, it says that instead.
#[must_use]
pub fn said(error: &AppError) -> String {
    if error.exit_code == EXIT_NOT_INITIALIZED {
        return "Sign in first.".to_owned();
    }
    let message = sentence(&error.message);
    if error.hint.is_empty() {
        message
    } else {
        format!("{message} {}", sentence(&error.hint))
    }
}

/// Starts with a capital and ends with a full stop.
fn sentence(text: &str) -> String {
    let text = text.trim();
    let mut chars = text.chars();
    let Some(first) = chars.next() else {
        return String::new();
    };
    let mut out: String = first.to_uppercase().chain(chars).collect();
    if !out.ends_with(['.', '!', '?']) {
        out.push('.');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cli_failure_reads_as_sentences() {
        let mut error = AppError::usage("unknown source: nope");
        error.hint = "Pick one of the listed sources".to_owned();
        assert_eq!(
            said(&error),
            "Unknown source: nope. Pick one of the listed sources."
        );
    }

    #[test]
    fn a_machine_that_is_not_signed_in_is_told_to_sign_in_here() {
        assert_eq!(said(&AppError::not_initialized()), "Sign in first.");
    }
}
