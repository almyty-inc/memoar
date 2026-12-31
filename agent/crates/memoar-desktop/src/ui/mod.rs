//! Each screen fills the native window and pins its own actions.

mod agents;
pub(crate) mod brand;
mod chat_accounts;
mod chrome;
mod controls;
mod look;
mod page;
mod providers;
mod settings;
mod sign_in;
mod sign_in_server;
mod status;
mod style;

use nsh_core::ui::prelude::*;

use crate::controller::Controller;
use crate::setup_ctl::Route;
use look::look;
use page::page;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Screen {
    Fatal,
    Loading,
    SignIn,
    Status,
    Settings,
    ChatAccounts,
}

fn screen_of(ctl: Controller) -> Screen {
    if ctl.fatal.get().is_some() {
        Screen::Fatal
    } else {
        match ctl.status.get() {
            None => Screen::Loading,
            Some(status) if status.signed_in && ctl.route.get() == Route::ChatAccounts => {
                Screen::ChatAccounts
            }
            Some(status) if status.signed_in && ctl.route.get() == Route::Home => Screen::Status,
            Some(status) if status.signed_in => Screen::Settings,
            Some(_) => Screen::SignIn,
        }
    }
}

fn content(ctl: Controller) -> impl IntoElement {
    let screen = computed(move || screen_of(ctl));
    view()
        .flex_1()
        .child(when(
            move || screen.get() == Screen::Fatal,
            move || {
                page(style::note(move || {
                    format!(
                        "Memoar cannot start: {}",
                        ctl.fatal.get().unwrap_or_default()
                    )
                }))
            },
        ))
        .child(when(
            move || screen.get() == Screen::Loading,
            || {
                page(style::note(|| {
                    "Reading this machine's configuration.".to_owned()
                }))
            },
        ))
        .child(when(
            move || screen.get() == Screen::SignIn,
            move || sign_in::screen(ctl),
        ))
        .child(when(
            move || screen.get() == Screen::Status,
            move || status::screen(ctl),
        ))
        .child(when(
            move || screen.get() == Screen::Settings,
            move || settings::screen(ctl),
        ))
        .child(when(
            move || screen.get() == Screen::ChatAccounts,
            move || chat_accounts::screen(ctl),
        ))
}

pub(crate) fn root(ctl: Controller) -> impl IntoElement {
    let l = look();
    chrome::configure();
    view()
        .flex_1()
        .bg(l.canvas)
        .text_color(l.text)
        .font_family("system-ui")
        .child(content(ctl))
}
