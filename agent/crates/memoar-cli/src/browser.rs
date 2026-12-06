//! Opening the sign-in page in the person's browser.
//!
//! Each desktop has a program for this: `open` on macOS, the URL handler of
//! `url.dll` on Windows and `xdg-open` elsewhere. No shell is involved, so a
//! URL with `&` in it reaches the browser as written. The desktop app opens
//! the web app the same way.

use std::process::{Command, Stdio};

/// Whether `url` is one this will hand to the system at all. Only web
/// addresses: the URL comes from the archive, and a `file:` URL or a bare path
/// would make the system launcher open something that is not a browser.
pub(crate) fn is_web_address(url: &str) -> bool {
    (url.starts_with("http://") || url.starts_with("https://"))
        && !url.contains(char::is_whitespace)
}

#[cfg(target_os = "macos")]
fn launcher(url: &str) -> Option<Command> {
    let mut command = Command::new("open");
    command.arg(url);
    Some(command)
}

#[cfg(target_os = "windows")]
fn launcher(url: &str) -> Option<Command> {
    let mut command = Command::new("rundll32");
    command.args(["url.dll,FileProtocolHandler", url]);
    Some(command)
}

/// A session with no display, such as SSH into a server, has no browser to
/// open, and `xdg-open` there may start a text browser on the very terminal
/// that is about to print the code.
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn launcher(url: &str) -> Option<Command> {
    let display = ["DISPLAY", "WAYLAND_DISPLAY"]
        .iter()
        .any(|name| std::env::var_os(name).is_some_and(|value| !value.is_empty()));
    if !display {
        return None;
    }
    let mut command = Command::new("xdg-open");
    command.arg(url);
    Some(command)
}

/// Opens `url` in the default browser. False when there is no browser to
/// open, or the launcher failed, so the caller prints the address instead.
///
/// Waits for the launcher, not the browser. Its output is discarded, because
/// the terminal is where the code is shown.
pub(crate) fn open(url: &str) -> bool {
    if !is_web_address(url) {
        return false;
    }
    let Some(mut command) = launcher(url) else {
        return false;
    };
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_web_addresses_are_opened() {
        assert!(is_web_address(
            "https://app.memoar.dev/device?code=BCDF-GHJK"
        ));
        assert!(is_web_address("http://localhost:5173/device"));
        assert!(!is_web_address("file:///etc/passwd"));
        assert!(!is_web_address("/Applications/Calculator.app"));
        assert!(!is_web_address("https://app.memoar.dev/device extra"));
        assert!(!open("file:///etc/passwd"));
    }
}
