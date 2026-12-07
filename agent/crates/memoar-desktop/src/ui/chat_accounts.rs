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
use crate::account_sync::control::{Accounts, ServiceView};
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

const INTRO: &str = "Sync conversations from your own chat accounts. You sign in to each \
service in its own window, and memoar reads your history there, a few requests a minute, \
then uploads it with this machine's sessions.";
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
        move || accounts.open.set(false),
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
    let line = status::phrase(&service.state, chrono::Utc::now());
    let count = status::chats(service.state.known.len()).filter(|_| service.state.connected);
    let words = count.map_or(line.clone(), |count| format!("{line} · {count}"));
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
        .child(
            text(format!(
                "Syncs your own {} account. {}'s terms apply.",
                service.name, service.name
            ))
            .text_size(px(SMALL))
            .text_color(l.text_2),
        )
        .children(match &service.state.health {
            Health::Failed { message } if service.state.connected => Some(
                text(message.clone())
                    .test_id(id_for("account-error", service.id))
                    .text_size(px(SMALL))
                    .text_color(l.warning),
            ),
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
    let idle = !service.busy;
    let available = accounts.available();
    let mut buttons = view().flex_row().gap(px(8.0));
    if !service.state.connected {
        let label = format!("Connect {}", service.name);
        return buttons.child(button(
            leak_label(label),
            id_for("connect", id),
            || true,
            move || idle && available,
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
        buttons = buttons
            .child(button(
                || "Sync now".to_owned(),
                id_for("sync", id),
                || false,
                move || idle && !paused && available,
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
