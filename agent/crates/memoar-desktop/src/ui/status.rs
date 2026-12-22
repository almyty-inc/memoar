//! The status screen: what this machine captured, what failed, and the
//! controls that change it, as grouped lists of facts.

use nsh_core::ui::FontWeight;
use nsh_core::ui::prelude::*;

use super::agents;
use super::controls::button;
use super::look::{look, motion};
use super::page::page_with;
use super::style::{
    BASE, SMALL, below, fact, fact_id, failure_text, label, maybe, note, row, title,
};
use crate::capture::Status;
use crate::controller::Controller;
use crate::schedule::{Mode, caption};
use crate::setup_ctl::Route;
use crate::words;

const CAPTURE_KEYS: &str = "mod+r";
const WEB_APP_KEYS: &str = "mod+o";

pub(crate) fn screen(ctl: Controller) -> impl IntoElement {
    let status = move || ctl.status.get().unwrap_or_default();
    on_key(CAPTURE_KEYS, move |_| ctl.capture());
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
        .child(below(20.0, facts(ctl, status)))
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
            text(move || caption(ctl.mode()).to_owned())
                .test_id("mode")
                .text_size(px(BASE))
                .text_color(l.text_2),
        );
    let about = view()
        .flex_1()
        .child(title("This machine"))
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
                        if ctl.busy.get() {
                            "Capturing".to_owned()
                        } else {
                            "Capture now".to_owned()
                        }
                    },
                    "capture-now",
                    || true,
                    move || ctl.can_capture(),
                    Some(key_label(CAPTURE_KEYS)),
                    move || ctl.capture(),
                )),
        )
}

fn facts(ctl: Controller, status: impl Fn() -> Status + Copy + 'static) -> impl IntoElement {
    let held = move || status().held.is_some_and(|held| held > 0);
    view()
        .child(fact(true, "Archive", move || {
            status().endpoint.unwrap_or_default()
        }))
        .child(fact(false, "Web app", move || {
            ctl.web_app().unwrap_or_default()
        }))
        .child(fact_id("Machine", move || {
            status().machine_id.unwrap_or_default()
        }))
        .child(fact(false, "Last capture", move || {
            words::last_capture(status().last_sync_at.as_deref(), ctl.now.get())
        }))
        .child(fact(false, "Last upload", move || {
            words::count(status().last_uploaded, "session")
        }))
        .child(fact(false, "Uploaded in all", move || {
            words::count(status().uploaded_total, "artifact")
        }))
        .child(fact(false, "Waiting", move || {
            let status = status();
            words::waiting(status.queued, status.retrying)
        }))
        .child(sources(status))
        .child(when(held, move || {
            fact(false, "Held back", move || {
                words::count(status().held, "artifact")
            })
        }))
}

/// The agents found on this machine, each with its mark.
fn sources(status: impl Fn() -> Status + Copy + 'static) -> impl IntoElement {
    row(false).child(label("Sources")).child(dynamic(move || {
        let Status {
            sources: names,
            agents: counts,
            ..
        } = status();
        if names.is_empty() {
            return text(words::sources(&names))
                .text_size(px(14.0))
                .font_weight(FontWeight::MEDIUM)
                .into_element();
        }
        let mut found = view().flex_row().flex_wrap().gap_x(px(14.0)).gap_y(px(6.0));
        for name in names {
            // The sessions captured from it, when the queue has any.
            let sessions = counts
                .iter()
                .find(|agent| agent.name == name)
                .map(|agent| agent.sessions.to_string());
            found = found.child(
                view()
                    .flex_row()
                    .items_center()
                    .gap(px(7.0))
                    .child(agents::mark(&name, 20.0))
                    .child(
                        text(name)
                            .text_size(px(14.0))
                            .font_weight(FontWeight::MEDIUM),
                    )
                    .child(
                        text(sessions.unwrap_or_default())
                            .text_size(px(SMALL))
                            .text_color(look().text_2),
                    ),
            );
        }
        found.into_element()
    }))
}

/// Leaving the window: settings, the web app, or this machine's sign-in.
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
        .child(button(
            || "Chat accounts".to_owned(),
            "chat-accounts",
            || false,
            || true,
            None,
            move || ctl.open(Route::ChatAccounts),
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
        .child(button(
            || "Sign out".to_owned(),
            "sign-out",
            || false,
            move || !ctl.busy.get(),
            None,
            move || ctl.sign_out(),
        ))
}
