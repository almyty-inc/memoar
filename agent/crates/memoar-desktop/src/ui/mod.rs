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
            Some(status) if status.signed_in && ctl.route.get().is_accounts() => {
                Screen::ChatAccounts
            }
            Some(status) if status.signed_in && ctl.route.get() == Route::Home => Screen::Status,
            Some(status) if status.signed_in => Screen::Settings,
            Some(_) => Screen::SignIn,
        }
    }
}

/// Keep the same destinations in reach while inspecting a long list.
fn navigation(ctl: Controller) -> impl IntoElement {
    let l = look();
    let route = move || ctl.route.get();
    let tabs = view()
        .flex_row()
        .flex_1()
        .max_w(px(362.0))
        .bg(l.inset)
        .p(px(3.0))
        .rounded(px(9.0))
        .child(controls::segment(
            "Overview",
            "overview",
            move || route() == Route::Home,
            || true,
            move || ctl.open(Route::Home),
        ))
        .child(controls::segment(
            "Accounts",
            "chat-accounts",
            move || route().is_accounts(),
            || true,
            move || ctl.open(Route::ChatAccounts),
        ))
        .child(controls::segment(
            "Settings",
            "open-settings",
            move || route() != Route::Home && !route().is_accounts(),
            || true,
            move || ctl.open(Route::Menu),
        ));
    view()
        .items_center()
        .py(px(10.0))
        .bg(l.surface)
        .border_b(px(look::hair()))
        .border_color(l.rule)
        .child(
            view()
                .w_full()
                .max_w(px(720.0))
                .px(px(20.0))
                .items_center()
                .flex_row()
                .justify_between()
                .gap(px(12.0))
                .child(brand::wordmark(16.0))
                .child(tabs)
                .child(controls::button(
                    || "Open archive ↗".into(),
                    "open-web-app",
                    || false,
                    move || ctl.web_app().is_some(),
                    None,
                    move || ctl.open_web_app(),
                )),
        )
}

fn content(ctl: Controller) -> impl IntoElement {
    let screen = computed(move || screen_of(ctl));
    let signed_in = computed(move || {
        matches!(
            screen.get(),
            Screen::Status | Screen::ChatAccounts | Screen::Settings
        )
    });
    view()
        .flex_1()
        .child(when(
            move || signed_in.get(),
            move || {
                on_key("mod+o", move |_| ctl.open_web_app());
                navigation(ctl)
            },
        ))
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
    look::canvas()
        .flex_1()
        .text_color(l.text)
        .font_family("system-ui")
        .child(content(ctl))
}
