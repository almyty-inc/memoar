//! The icon next to the clock: what is syncing, and the few controls a person
//! reaches for without opening the window.
//!
//! NSH 0.2.0 has no status-item API, so each desktop's own is used here:
//! `NSStatusItem` on macOS, `Shell_NotifyIconW` on Windows and a
//! StatusNotifierItem over D-Bus on Linux. [`model`] decides what they show,
//! and they only draw it and report what was picked.
//!
//! The backends also take over the window's close button. With a tray the
//! window hides and the app keeps syncing. Without one (a Linux desktop with
//! no tray host) nothing changes and closing the window quits, as before.

pub mod icon;
pub mod model;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub(crate) use macos::hide_dock_when_idle;
#[cfg(target_os = "windows")]
mod win32;
#[cfg(target_os = "windows")]
mod win32_window;

use std::sync::mpsc::Sender;

pub use model::{Action, Entry, Glyph, Snapshot, TrayView};

/// A running tray. Every method may be called from any thread and returns at
/// once: the work happens on the thread the platform requires.
pub trait Tray: Send + Sync {
    /// Draws `view`: icon, tooltip and menu.
    fn update(&self, view: &TrayView);
    /// Brings the window to the front.
    fn show_window(&self);
    /// Removes the icon and ends the application.
    fn quit(&self);
}

/// The variable that turns the tray off (`0`), for a run that must not put
/// an icon in the menu bar.
pub const TRAY_VAR: &str = "MEMOAR_DESKTOP_TRAY";

/// Installs the tray. `actions` receives what the person picks. With
/// `start_hidden` the window is hidden once the icon is in place.
///
/// `None` where the tray is turned off. A platform that cannot show one is
/// found out later and leaves the window as it is.
#[must_use]
pub fn start(actions: Sender<Action>, start_hidden: bool) -> Option<Box<dyn Tray>> {
    if std::env::var(TRAY_VAR).as_deref() == Ok("0") {
        return None;
    }
    platform(actions, start_hidden)
}

#[cfg(target_os = "macos")]
fn platform(actions: Sender<Action>, start_hidden: bool) -> Option<Box<dyn Tray>> {
    Some(Box::new(macos::MacTray::start(actions, start_hidden)))
}

#[cfg(target_os = "windows")]
fn platform(actions: Sender<Action>, start_hidden: bool) -> Option<Box<dyn Tray>> {
    Some(Box::new(win32::WinTray::start(actions, start_hidden)))
}

#[cfg(target_os = "linux")]
fn platform(actions: Sender<Action>, start_hidden: bool) -> Option<Box<dyn Tray>> {
    Some(Box::new(linux::LinuxTray::start(actions, start_hidden)))
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn platform(_actions: Sender<Action>, _start_hidden: bool) -> Option<Box<dyn Tray>> {
    None
}
