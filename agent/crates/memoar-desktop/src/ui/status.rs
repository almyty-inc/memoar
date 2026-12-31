//! Capture controls, exceptions and per-provider progress on this computer.
use nsh_core::ui::prelude::*;

use super::controls::button;
use super::look::{look, motion};
use super::page::page_with;
use super::providers;
use super::style::{BASE, SMALL, below, failure_text, maybe, note, title};
use crate::capture::Status;
use crate::controller::Controller;
use crate::schedule::{Mode, caption};
use crate::setup_ctl::Route;
use crate::words;

const CAPTURE_KEYS: &str = "mod+r";
const WEB_APP_KEYS: &str = "mod+o";

pub(crate) fn screen(ctl: Controller) -> impl IntoElement {
    let status = move || ctl.status.get().unwrap_or_default();
    on_key(CAPTURE_KEYS, move |_| ctl.sync_all());
    on_key(WEB_APP_KEYS, move |_| ctl.open_web_app());
    let body = view()
        .child(header(ctl, status))
        .child(maybe(16.0, move || {
            ctl.last_error()
                .map(|failure| failure_text("capture-error", failure))
        }))
        .child(when(
            move || ctl.mode() == Mode::Stopped,
            move || {
                view().mt(px(12.0)).flex_row().child(button(
                    || "Sign in again".to_owned(),
                    "sign-in-again",
                    || true,
                    || true,
                    None,
                    move || ctl.sign_out(),
                ))
            },
        ))
        .child(maybe(10.0, move || {
            queue_notice(&status()).map(|s| note(move || s.clone()))
        }))
        .child(below(16.0, providers::overview(ctl)))
        .child(maybe(12.0, move || {
            ctl.notice.get().map(|notice| note(move || notice.clone()))
        }));
    page_with(body, footer(ctl))
}

/// The title and what capture is doing, with the two capture controls.
fn header(ctl: Controller, status: impl Fn() -> Status + Copy + 'static) -> impl IntoElement {
    let l = look();
    let tone = move || match ctl.mode() {
        Mode::Stopped => l.danger,
        Mode::Paused | Mode::SignedOut => l.warning,
        Mode::Capturing | Mode::Busy => l.ok,
    };
    let state = view()
        .flex_row()
        .items_center()
        .gap(px(6.0))
        .child(
            view()
                .w(px(7.0))
                .h(px(7.0))
                .rounded(px(3.5))
                .bg(tone)
                .transition_colors()
                .duration(motion()),
        )
        .child(
            text(move || {
                if ctl.paused.get() && ctl.external_sync() {
                    "App paused · CLI syncing".to_owned()
                } else if ctl.paused.get() && (ctl.busy.get() || ctl.accounts.importing()) {
                    "Paused · finishing current work".to_owned()
                } else if ctl.external_sync() {
                    "Syncing via CLI".to_owned()
                } else if ctl.mode() == Mode::Busy {
                    "Checking local changes".into()
                } else if ctl.mode() == Mode::Capturing && ctl.accounts.importing() {
                    "Checking chat accounts".into()
                } else {
                    caption(ctl.mode()).to_owned()
                }
            })
            .test_id("mode")
            .text_size(px(BASE))
            .text_color(l.text_2),
        );
    let about = view()
        .flex_1()
        .child(title("Sync overview"))
        .child(below(4.0, state))
        .child(maybe(4.0, move || {
            status().disk_low.map(|detail| {
                text(words::disk(Some(&detail)))
                    .text_size(px(SMALL))
                    .text_color(l.warning)
            })
        }));
    view()
        .flex_row()
        .items_start()
        .gap(px(12.0))
        .child(about)
        .child(
            view()
                .flex_row()
                .gap(px(8.0))
                .child(button(
                    move || {
                        if ctl.paused.get() {
                            "Resume".to_owned()
                        } else {
                            "Pause".to_owned()
                        }
                    },
                    "pause",
                    || false,
                    move || ctl.mode() != Mode::Stopped,
                    None,
                    move || ctl.toggle_pause(),
                ))
                .child(button(
                    move || {
                        if ctl.external_sync() || ctl.busy.get() || ctl.accounts.importing() {
                            "Syncing…".to_owned()
                        } else {
                            "Sync now".to_owned()
                        }
                    },
                    "capture-now",
                    || true,
                    move || ctl.can_sync(),
                    Some(key_label(CAPTURE_KEYS)),
                    move || ctl.sync_all(),
                )),
        )
}

fn queue_notice(status: &Status) -> Option<String> {
    let mut parts = Vec::new();
    for (count, label) in [
        (status.queued, "waiting to upload"),
        (status.retrying, "to retry"),
        (status.held, "held by capture rules"),
    ] {
        if let Some(n) = count.filter(|n| *n > 0) {
            parts.push(format!("{n} {label}"));
        }
    }
    (!parts.is_empty()).then(|| parts.join(" · "))
}
/// Leaving the window: settings or the web app.
fn footer(ctl: Controller) -> impl IntoElement {
    view()
        .flex_row()
        .gap(px(8.0))
        .child(button(
            || "Settings".to_owned(),
            "open-settings",
            || false,
            || true,
            None,
            move || ctl.open(Route::Menu),
        ))
        .child(view().flex_1())
        .child(button(
            || "Open web app".to_owned(),
            "open-web-app",
            || false,
            || true,
            Some(key_label(WEB_APP_KEYS)),
            move || ctl.open_web_app(),
        ))
}
