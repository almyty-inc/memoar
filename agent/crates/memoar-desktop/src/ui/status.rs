//! Capture controls, exceptions and per-provider progress on this computer.
use nsh_core::ui::prelude::*;

use super::controls::button;
use super::look::{look, motion};
use super::page::page;
use super::providers;
use super::style::{SMALL, below, failure_text, maybe, note};
use crate::capture::Status;
use crate::controller::Controller;
use crate::schedule::{Mode, caption};
use nsh_core::ui::FontWeight;

use crate::failure::FailureKind;
use crate::words;

const CAPTURE_KEYS: &str = "mod+r";

pub(crate) fn screen(ctl: Controller) -> impl IntoElement {
    let status = move || ctl.status.get().unwrap_or_default();
    on_key(CAPTURE_KEYS, move |_| ctl.sync_all());

    let body = view()
        .child(header(ctl, status))
        .child(maybe(16.0, move || {
            ctl.last_error()
                .filter(|failure| failure.kind != FailureKind::Unreachable)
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
        .child(maybe(8.0, move || {
            ctl.setup
                .problem
                .get()
                .map(|message| text(message).text_color(look().danger).text_size(px(SMALL)))
        }))
        .child(below(16.0, providers::overview(ctl)))
        .child(maybe(12.0, move || {
            ctl.notice.get().map(|notice| note(move || notice.clone()))
        }));
    page(body)
}

/// The title and what capture is doing, with the two capture controls.
fn header(ctl: Controller, status: impl Fn() -> Status + Copy + 'static) -> impl IntoElement {
    let l = look();
    let tone = move || {
        if status().disk_low.is_some()
            || ctl
                .last_error()
                .is_some_and(|e| e.kind == FailureKind::Unreachable)
        {
            l.warning
        } else {
            match ctl.mode() {
                Mode::Stopped => l.danger,
                Mode::Paused | Mode::SignedOut => l.warning,
                Mode::Capturing | Mode::Busy => l.ok,
            }
        }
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
                if status().disk_low.is_some() && !ctl.paused.get() {
                    "Low disk space".to_owned()
                } else if ctl.paused.get() && ctl.external_sync() {
                    "App paused · CLI syncing".to_owned()
                } else if ctl.paused.get() && (ctl.busy.get() || ctl.accounts.importing()) {
                    "Paused · finishing current work".to_owned()
                } else if !ctl.paused.get()
                    && ctl
                        .last_error()
                        .is_some_and(|e| e.kind == FailureKind::Unreachable)
                {
                    if ctl.busy.get() || ctl.external_sync() {
                        "Reconnecting…".to_owned()
                    } else {
                        "Archive unreachable".to_owned()
                    }
                } else if ctl.external_sync() {
                    "Syncing via CLI".to_owned()
                } else if ctl.mode() == Mode::Busy {
                    "Syncing sessions".into()
                } else if ctl.mode() == Mode::Capturing && ctl.accounts.importing() {
                    "Checking chat accounts".into()
                } else {
                    caption(ctl.mode()).to_owned()
                }
            })
            .test_id("mode")
            .text_size(px(17.0))
            .font_family(super::brand::SANS)
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(l.text),
        );
    let about = view()
        .flex_1()
        .child(state)
        .child(maybe(3.0, move || {
            let current = status();
            if current.disk_low.is_some() || current.last_error.is_some() || ctl.paused.get() {
                return None;
            }
            current.last_sync_at.map(|at| {
                text(format!(
                    "Last check {}",
                    crate::schedule::ago(&at, ctl.now.get())
                ))
                .text_size(px(SMALL))
                .text_color(l.text_2)
            })
        }))
        .child(maybe(4.0, move || {
            (ctl.last_error()
                .is_some_and(|e| e.kind == FailureKind::Unreachable)
                && !ctl.paused.get())
            .then(|| {
                text("Uploads will retry automatically.")
                    .test_id("capture-error")
                    .text_size(px(SMALL))
                    .text_color(l.text_2)
            })
        }))
        .child(maybe(4.0, move || {
            status().disk_low.map(|detail| {
                text(words::disk(Some(&detail)))
                    .text_size(px(SMALL))
                    .text_color(l.warning)
            })
        }));
    view()
        .flex_row()
        .items_center()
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
                    move || ctl.paused.get(),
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
                    || false,
                    move || ctl.can_sync(),
                    None,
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
