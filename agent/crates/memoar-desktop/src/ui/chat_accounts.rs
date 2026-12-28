//! The Chat accounts page: connect, pause, sync or disconnect each chat
//! service whose conversations account sync reads.

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use nsh_core::ui::FontWeight;
use nsh_core::ui::prelude::*;

use super::controls::button;
use super::look::look;
use super::page::page_with;
use super::style::{BASE, SMALL, below, maybe, note, row, title};
use crate::account_sync::control::{Accounts, Activity, ServiceView};
use crate::account_sync::state::Health;
use crate::account_sync::status;
use crate::controller::Controller;

thread_local! {
    static IDS: RefCell<HashMap<String, &'static str>> = RefCell::new(HashMap::new());
}

/// A test id for one service's control, made once and kept: the controls
/// take `&'static str`.
fn id_for(what: &str, service: &str) -> &'static str {
    let key = format!("{what}-{service}");
    IDS.with(|ids| {
        *ids.borrow_mut()
            .entry(key.clone())
            .or_insert_with(|| Box::leak(key.into_boxed_str()))
    })
}

const INTRO: &str = "Connect an account to import your chats. Memoar checks your saved session first and opens a sign-in window only if needed.";
const UNVERIFIED: &str =
    "Unverified: not yet checked against a real account. Some chats may not import.";
const UNAVAILABLE: &str =
    "Signing in needs macOS 14 or later, WebView2 on Windows, or WebKitGTK 6 on Linux.";

pub(crate) fn screen(ctl: Controller) -> impl IntoElement {
    let accounts = ctl.accounts;
    let fetched: Rc<dyn Fn()> = Rc::new(move || ctl.capture());
    let body = view()
        .child(title("Chat accounts"))
        .child(below(8.0, note(|| INTRO.to_owned())))
        .child(maybe(8.0, move || {
            (!accounts.available()).then(|| note(|| UNAVAILABLE.to_owned()))
        }))
        .child(below(
            16.0,
            dynamic(move || {
                let mut list = view();
                for (index, service) in accounts.views.get().into_iter().enumerate() {
                    if service.activity == Activity::Idle
                        && (service.state.next_slot.is_some()
                            || matches!(
                                service.state.health,
                                Health::Throttled { .. } | Health::Capped | Health::Failed { .. }
                            ))
                    {
                        // Refresh the action when the wait expires, even if no pass has run.
                        let _ = ctl.now.get();
                    }
                    list = list.child(entry(accounts, index == 0, service, fetched.clone()));
                }
                list.into_element()
            }),
        ))
        .child(maybe(12.0, move || {
            accounts.notice.get().map(|notice| {
                view()
                    .test_id("accounts-notice")
                    .child(note(move || notice.clone()))
            })
        }));
    let footer = view().flex_row().justify_end().child(button(
        || "Back".to_owned(),
        "accounts-back",
        || false,
        || true,
        None,
        move || ctl.open(crate::setup_ctl::Route::Home),
    ));
    page_with(body, footer)
}

fn entry(
    accounts: Accounts,
    first: bool,
    service: ServiceView,
    fetched: Rc<dyn Fn()>,
) -> impl IntoElement {
    let l = look();
    let line = match service.activity {
        Activity::CheckingSignIn => format!("Checking your {} session…", service.name),
        Activity::SigningIn => {
            format!("Finish signing in to {} in the other window.", service.name)
        }
        Activity::Importing => "Connected · Importing chats…".to_owned(),
        Activity::Updating => "Updating…".to_owned(),
        Activity::Idle => status::phrase(&service.state, chrono::Utc::now()),
    };
    let count = status::chats(service.state.known.len()).filter(|_| service.state.connected);
    let words = match (count, service.uploaded) {
        (Some(count), Some(sent)) => format!(
            "{count} saved · {} uploaded\n{line}",
            sent.min(service.state.known.len())
        ),
        (Some(count), None) => format!("{line} · {count}"),
        _ => line,
    };
    let words = match status::files(&service.state).filter(|_| service.state.connected) {
        Some(files) => format!("{words}\n{files}"),
        None => words,
    };
    let about = view()
        .flex_1()
        .gap(px(2.0))
        .child(
            text(service.name)
                .text_size(px(14.0))
                .font_weight(FontWeight::SEMIBOLD),
        )
        .child(
            text(words)
                .test_id(id_for("account-status", service.id))
                .text_size(px(BASE))
                .text_color(l.text_2),
        )
        .children((!service.verified).then(|| {
            text(UNVERIFIED)
                .test_id(id_for("account-unverified", service.id))
                .text_size(px(SMALL))
                .text_color(l.text_2)
        }))
        .children(service.result.as_ref().map(|message| {
            text(message.clone())
                .test_id(id_for("sync-result", service.id))
                .text_size(px(SMALL))
                .text_color(l.text_2)
        }))
        .children(match &service.state.health {
            Health::Failed { message }
                if service.state.connected && service.activity == Activity::Idle =>
            {
                Some(
                    text(message.clone())
                        .test_id(id_for("account-error", service.id))
                        .text_size(px(SMALL))
                        .text_color(l.warning),
                )
            }
            _ => None,
        });
    row(first)
        .items_start()
        .py(px(10.0))
        .child(about)
        .child(actions(accounts, &service, fetched))
}

fn actions(accounts: Accounts, service: &ServiceView, fetched: Rc<dyn Fn()>) -> impl IntoElement {
    let id = service.id;
    let idle = service.activity == Activity::Idle;
    let syncing = service.activity == Activity::Importing;
    let available = accounts.available();
    let mut buttons = view().flex_row().gap(px(8.0));
    if service.activity == Activity::SigningIn {
        return buttons
            .child(button(
                || "Show sign-in".to_owned(),
                id_for("show-sign-in", id),
                || true,
                || true,
                None,
                move || accounts.sign_in_window(id, true),
            ))
            .child(button(
                || "Cancel".to_owned(),
                id_for("cancel-sign-in", id),
                || false,
                || true,
                None,
                move || accounts.sign_in_window(id, false),
            ));
    }
    if !service.state.connected {
        let throttled = matches!(service.state.health, Health::Throttled { until } if until > chrono::Utc::now());
        let label = format!("Connect {}", service.name);
        return buttons.child(button(
            leak_label(label),
            id_for("connect", id),
            || true,
            move || idle && available && !throttled,
            None,
            move || accounts.connect(id, fetched.clone()),
        ));
    }
    if service.state.health == Health::NeedsSignIn {
        buttons = buttons.child(button(
            || "Sign in".to_owned(),
            id_for("sign-in", id),
            || true,
            move || idle && available,
            None,
            move || accounts.connect(id, fetched.clone()),
        ));
    } else {
        let paused = service.state.paused;
        let waiting = !paused && !service.state.due(chrono::Utc::now());
        let label = if syncing {
            "Syncing…"
        } else if waiting {
            "Waiting…"
        } else {
            "Sync now"
        };
        buttons = buttons
            .child(button(
                move || label.to_owned(),
                id_for("sync", id),
                || false,
                move || idle && !paused && !waiting && available,
                None,
                move || accounts.sync_now(id, fetched.clone()),
            ))
            .child(button(
                move || if paused { "Resume" } else { "Pause" }.to_owned(),
                id_for("pause", id),
                || false,
                move || idle,
                None,
                move || accounts.toggle_pause(id),
            ));
    }
    buttons.child(button(
        || "Disconnect".to_owned(),
        id_for("disconnect", id),
        || false,
        move || idle,
        None,
        move || accounts.disconnect(id),
    ))
}

/// A label closure over text made at render time.
fn leak_label(label: String) -> impl Fn() -> String + Copy + 'static {
    let label: &'static str = id_for("label", &label);
    let text = label.strip_prefix("label-").unwrap_or(label);
    move || text.to_owned()
}
