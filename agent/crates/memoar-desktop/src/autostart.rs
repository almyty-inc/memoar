//! "Open Memoar at login": the app itself, started by the desktop's own mechanism.
//!
//! A LaunchAgent on macOS, an XDG autostart entry on Linux and the `Run` key
//! on Windows. Each only starts the app at the next login. Nothing is started
//! now, so turning it on never runs a second copy beside this one.
//!
//! The CLI's `memoar service` is a different program with its own definition,
//! and the app does not install or remove it. Settings says when it is there.

use std::path::Path;
#[cfg(not(target_os = "windows"))]
use std::path::PathBuf;

/// The name every mechanism files the entry under.
pub const LABEL: &str = "dev.memoar.desktop";

pub(crate) const BACKGROUND: &str = "--background";

/// What starts the app: `open -a` on the bundle when there is one, so macOS
/// launches it as an app, else the executable.
#[must_use]
pub fn launch_command(exe: &Path) -> Vec<String> {
    let bundle = exe
        .ancestors()
        .find(|dir| dir.extension().is_some_and(|ext| ext == "app"));
    match bundle {
        Some(bundle) if cfg!(target_os = "macos") => vec![
            "/usr/bin/open".to_owned(),
            "-g".to_owned(),
            "-a".to_owned(),
            bundle.display().to_string(),
            "--args".to_owned(),
            BACKGROUND.to_owned(),
        ],
        _ if cfg!(target_os = "macos") => vec![exe.display().to_string(), BACKGROUND.to_owned()],
        _ => vec![exe.display().to_string()],
    }
}

fn xml(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// The LaunchAgent property list.
#[must_use]
pub fn launch_agent(command: &[String]) -> String {
    let arguments: String = command
        .iter()
        .map(|argument| format!("    <string>{}</string>\n", xml(argument)))
        .collect();
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
         <!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n\
         <plist version=\"1.0\">\n<dict>\n\
         \x20 <key>Label</key>\n  <string>{LABEL}</string>\n\
         \x20 <key>ProgramArguments</key>\n  <array>\n{arguments}  </array>\n\
         \x20 <key>RunAtLoad</key>\n  <true/>\n\
         \x20 <key>ProcessType</key>\n  <string>Interactive</string>\n\
         </dict>\n</plist>\n"
    )
}

/// An argument quoted for a desktop entry's `Exec` key.
fn exec_quote(argument: &str) -> String {
    let mut quoted = String::from("\"");
    for c in argument.chars() {
        if matches!(c, '"' | '`' | '$' | '\\') {
            quoted.push('\\');
        }
        quoted.push(c);
    }
    quoted.push('"');
    quoted
}

/// The XDG autostart entry.
#[must_use]
pub fn desktop_entry(command: &[String]) -> String {
    let exec: Vec<String> = command.iter().map(|a| exec_quote(a)).collect();
    format!(
        "[Desktop Entry]\nType=Application\nName=memoar\n\
         Comment=Syncs this machine's coding sessions to your memoar archive\n\
         Exec={}\nIcon={LABEL}\nTerminal=false\nX-GNOME-Autostart-enabled=true\n",
        exec.join(" ")
    )
}

#[cfg(not(target_os = "windows"))]
fn home() -> Result<PathBuf, String> {
    std::env::var_os("HOME")
        .filter(|home| !home.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| "The home directory is not known (HOME is not set).".to_owned())
}

/// Where the entry file goes, on the desktops that use one.
#[cfg(not(target_os = "windows"))]
fn entry_file() -> Result<PathBuf, String> {
    if cfg!(target_os = "macos") {
        return Ok(home()?.join(format!("Library/LaunchAgents/{LABEL}.plist")));
    }
    let config = std::env::var_os("XDG_CONFIG_HOME")
        .filter(|dir| !dir.is_empty())
        .map_or_else(
            || home().map(|home| home.join(".config")),
            |dir| Ok(PathBuf::from(dir)),
        )?;
    Ok(config.join(format!("autostart/{LABEL}.desktop")))
}

fn this_program() -> Result<Vec<String>, String> {
    let exe = std::env::current_exe()
        .map_err(|error| format!("Cannot tell where this app is installed: {error}"))?;
    Ok(launch_command(&exe))
}

/// Whether the app starts at login now.
///
/// # Errors
/// When the setting cannot be read.
#[cfg(not(target_os = "windows"))]
pub fn enabled() -> Result<bool, String> {
    Ok(entry_file()?.exists())
}

/// Turns starting at login on or off, and returns the new state.
///
/// # Errors
/// When the entry cannot be written or removed.
#[cfg(not(target_os = "windows"))]
pub fn set(on: bool) -> Result<bool, String> {
    let file = entry_file()?;
    let failed = |error: std::io::Error| format!("Cannot change {}: {error}", file.display());
    if on {
        let command = this_program()?;
        let contents = if cfg!(target_os = "macos") {
            launch_agent(&command)
        } else {
            desktop_entry(&command)
        };
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir).map_err(failed)?;
        }
        std::fs::write(&file, contents).map_err(failed)?;
    } else if file.exists() {
        std::fs::remove_file(&file).map_err(failed)?;
    }
    enabled()
}

#[cfg(target_os = "windows")]
const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";

/// `reg.exe` without a console window flashing up.
#[cfg(target_os = "windows")]
fn reg(arguments: &[&str]) -> Result<bool, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    std::process::Command::new("reg")
        .args(arguments)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map(|output| output.status.success())
        .map_err(|error| format!("Cannot run reg.exe: {error}"))
}

#[cfg(target_os = "windows")]
pub fn enabled() -> Result<bool, String> {
    reg(&["query", RUN_KEY, "/v", "memoar"])
}

#[cfg(target_os = "windows")]
pub fn set(on: bool) -> Result<bool, String> {
    if on {
        let value = format!("\"{}\"", this_program()?.join(" "));
        reg(&[
            "add", RUN_KEY, "/v", "memoar", "/t", "REG_SZ", "/d", &value, "/f",
        ])?;
    } else {
        reg(&["delete", RUN_KEY, "/v", "memoar", "/f"])?;
    }
    enabled()
}

#[cfg(test)]
#[path = "autostart_tests.rs"]
mod tests;
