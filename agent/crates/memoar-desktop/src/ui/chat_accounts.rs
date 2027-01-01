//! The Chat accounts page: connect, pause, sync or disconnect each chat
//! service whose conversations account sync reads.

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use nsh_core::ui::prelude::*;

use super::controls::{button, field, named_button};
use super::look::look;
use super::page::page;
use super::style::{BASE, SMALL, below, maybe, note, row, title};
use crate::account_sync::control::{Accounts, Activity, ServiceView};
use crate::account_sync::state::Health;
use crate::account_sync::status;
use crate::controller::Controller;
use crate::setup_ctl::Route;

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

#[derive(Clone, Copy)]
struct Selection {
    more: Signal<Option<&'static str>>,
    confirming: Signal<Option<&'static str>>,
    adding: Signal<bool>,
    query: Signal<String>,
    file_query: Signal<String>,
}

fn unavailable_reason() -> &'static str {
    if std::env::var(crate::account_sync::web::WEBVIEW_VAR).as_deref() == Ok("0") {
        "Chat sign-in and sync are disabled for this run."
    } else if cfg!(target_os = "macos") {
        "Chat sign-in is unavailable. Check that your Mac is running macOS 14 or later."
    } else if cfg!(target_os = "windows") {
        "Chat sign-in is unavailable. Check that WebView2 is installed."
    } else if cfg!(target_os = "linux") {
        "Chat sign-in is unavailable. Check that WebKitGTK 6 is installed."
    } else {
        "Chat sign-in is unavailable on this device."
    }
}

pub(crate) fn screen(ctl: Controller) -> impl IntoElement {
    let accounts = ctl.accounts;
    let fetched: Rc<dyn Fn()> = Rc::new(move || ctl.capture_if_due());
    let initial = untracked(|| ctl.route.get());
    let selected = match initial {
        Route::AccountDetails(id) => Some(id),
        _ => None,
    };
    let selection = Selection {
        more: signal(selected),
        confirming: signal(None),
        adding: signal(initial == Route::AddAccount),
        query: signal(String::new()),
        file_query: signal(String::new()),
    };
    let active =
        |service: &ServiceView| service.state.connected || service.activity != Activity::Idle;
    let choosing = move || selection.adding.get() || !accounts.views.get().iter().any(active);
    let add = fetched.clone();
    let body = view()
        .child(
            view()
                .flex_row()
                .items_center()
                .justify_between()
                .child(dynamic(move || {
                    if choosing() {
                        title("Add account")
                    } else {
                        title("Chat accounts")
                    }
                }))
                .child(when(
                    move || accounts.views.get().iter().any(active),
                    move || {
                        view().flex_row().child(button(
                            move || {
                                if selection.adding.get() {
                                    "Cancel"
                                } else {
                                    "Add account"
                                }
                                .into()
                            },
                            "add-account",
                            || false,
                            || true,
                            None,
                            move || {
                                selection.query.set(String::new());
                                selection.more.set(None);
                                selection.confirming.set(None);
                                selection.adding.set(!selection.adding.get());
                            },
                        ))
                    },
                )),
        )
        .child(maybe(8.0, move || {
            ctl.paused.get().then(|| {
                note(|| {
                    "Sync paused. Resume from the overview to import chats and files.".to_owned()
                })
            })
        }))
        .child(maybe(8.0, move || {
            (!accounts.available()).then(|| note(|| unavailable_reason().to_owned()))
        }))
        .child(below(
            16.0,
            dynamic(move || {
                let mut list = super::style::group();
                if choosing() {
                    return view().into_element();
                }
                let mut services = accounts.views.get();
                services.sort_by_key(|s| Some(s.id) != selected);
                for (index, service) in services.into_iter().filter(active).enumerate() {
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
                    list = list.child(entry(
                        accounts,
                        index == 0,
                        service,
                        fetched.clone(),
                        selection,
                    ));
                }
                list.into_element()
            }),
        ))
        .child(when(choosing, move || {
            let add = add.clone();
            view()
                .gap(px(10.0))
                .child(field(
                    "Find a provider",
                    "provider-search",
                    selection.query,
                    false,
                    "Search by name",
                    || {},
                ))
                .child(note(|| {
                    "Unverified providers may import only part of your history.".into()
                }))
                .child(dynamic(move || {
                    let query = selection.query.get().trim().to_lowercase();
                    let mut list = super::style::group();
                    let mut first = true;
                    let _ = ctl.now.get();
                    for service in accounts
                        .views
                        .get()
                        .into_iter()
                        .filter(|v| !active(v) && v.name.to_lowercase().contains(&query))
                    {
                        list = list.child(entry(accounts, first, service, add.clone(), selection));
                        first = false;
                    }
                    if first {
                        list = list.child(note(|| "No matching providers.".into()));
                    }
                    list.into_element()
                }))
        }))
        .child(maybe(12.0, move || {
            accounts.notice.get().map(|notice| {
                view()
                    .test_id("accounts-notice")
                    .child(note(move || notice.clone()))
            })
        }));
    page(body)
}

fn entry(
    accounts: Accounts,
    first: bool,
    service: ServiceView,
    fetched: Rc<dyn Fn()>,
    selection: Selection,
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
    let id = service.id;
    let details = status::file_details(&service.state, chrono::Utc::now());
    let about = super::providers::account_summary(&service, line)
        .test_id(id_for("account-status", id))
        .children((!service.verified).then(|| {
            text("Unverified")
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
    let controls = actions(accounts, &service, fetched, selection, details);

    if !service.state.connected && service.activity == Activity::Idle {
        return row(first)
            .child(view().flex_1().child(about))
            .child(controls);
    }
    row(first)
        .flex_col()
        .items_start()
        .gap(px(9.0))
        .py(px(12.0))
        .child(about.w_full())
        .child(controls)
}

fn actions(
    accounts: Accounts,
    service: &ServiceView,
    fetched: Rc<dyn Fn()>,
    selection: Selection,
    details: Option<String>,
) -> View {
    let name = service.name;
    let id = service.id;
    let idle = service.activity == Activity::Idle;
    let syncing = service.activity == Activity::Importing;
    let available = accounts.available();
    let mut buttons = view().flex_row().items_center().gap(px(7.0));
    if service.activity == Activity::SigningIn {
        return buttons
            .child(named_button(
                name,
                || "Show sign-in".to_owned(),
                id_for("show-sign-in", id),
                || true,
                || true,
                None,
                move || accounts.sign_in_window(id, true),
            ))
            .child(named_button(
                name,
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
        return buttons.child(named_button(
            name,
            || "Connect".to_owned(),
            id_for("connect", id),
            || false,
            move || idle && available && !throttled,
            None,
            move || {
                selection.adding.set(false);
                selection.query.set(String::new());
                accounts.connect(id, fetched.clone());
            },
        ));
    }
    let picker = files_picker(accounts, service, fetched.clone(), selection);
    if service.state.health == Health::NeedsSignIn {
        buttons = buttons.child(named_button(
            name,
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
            .child(named_button(
                name,
                move || if paused { "Resume" } else { "Pause" }.to_owned(),
                id_for("pause", id),
                || false,
                move || idle,
                None,
                move || accounts.toggle_pause(id),
            ))
            .child(named_button(
                name,
                move || label.to_owned(),
                id_for("sync", id),
                || false,
                move || idle && !paused && !waiting && available && accounts.allowed(),
                None,
                move || accounts.sync_now(id, fetched.clone(), None),
            ));
    }
    let more = named_button(
        name,
        move || {
            if selection.more.get() == Some(id) {
                "Hide details"
            } else {
                "Details"
            }
            .to_owned()
        },
        id_for("more", id),
        || false,
        || true,
        None,
        move || {
            selection.confirming.set(None);
            selection.file_query.set(String::new());
            selection
                .more
                .set((selection.more.get() != Some(id)).then_some(id));
        },
    );
    let buttons = view()
        .flex_row()
        .items_center()
        .justify_between()
        .child(more)
        .child(buttons);
    let explanations = when(
        move || selection.more.get() == Some(id) && selection.confirming.get().is_none(),
        move || {
            view().children(details.clone().map(|message| {
                text(message)
                    .line_height(px(18.0))
                    .text_size(px(BASE))
                    .text_color(look().text_2)
            }))
        },
    );
    let disconnect = when(
        move || selection.more.get() == Some(id) && selection.confirming.get() != Some(id),
        move || {
            view().mt(px(10.0)).flex_row().child(named_button(
                name,
                || "Disconnect…".into(),
                id_for("disconnect", id),
                || false,
                move || idle,
                None,
                move || selection.confirming.set(Some(id)),
            ))
        },
    );
    let confirm = when(
        move || selection.confirming.get() == Some(id),
        move || {
            let prompt = note(move || {
                format!(
                    "Disconnect {name}? This clears the saved sign-in and sync history on this computer. Uploaded chats stay in your archive. Chats not uploaded yet are removed from the queue."
                )
            });
            let cancel = named_button(
                name,
                || "Cancel".into(),
                id_for("cancel-disconnect", id),
                || false,
                || true,
                None,
                move || selection.confirming.set(None),
            );
            let remove = named_button(
                name,
                || "Disconnect".into(),
                id_for("confirm-disconnect", id),
                || false,
                move || idle,
                None,
                move || {
                    selection.confirming.set(None);
                    selection.more.set(None);
                    accounts.disconnect(id);
                },
            );
            view().gap(px(8.0)).child(prompt).child(
                view()
                    .flex_row()
                    .justify_end()
                    .gap(px(8.0))
                    .child(cancel)
                    .child(remove),
            )
        },
    );
    view()
        .w_full()
        .gap(px(6.0))
        .child(buttons)
        .child(explanations)
        .child(picker)
        .child(disconnect)
        .child(confirm)
}

fn files_picker(
    accounts: Accounts,
    service: &ServiceView,
    fetched: Rc<dyn Fn()>,
    selection: Selection,
) -> impl IntoElement {
    let id = service.id;
    let name = service.name;
    let pending: Vec<_> = service
        .state
        .files
        .values()
        .filter(|entry| entry.status == crate::account_sync::files::FileStatus::Pending)
        .map(|entry| {
            (
                entry.file.id.clone(),
                entry.file.name.clone().unwrap_or_default(),
            )
        })
        .collect();
    let show = !pending.is_empty() && service.activity == Activity::Idle;
    let due = service.state.due(chrono::Utc::now()) && accounts.available();
    let query = selection.file_query;
    when(
        move || show && selection.more.get() == Some(id) && selection.confirming.get().is_none(),
        move || {
            let pending = pending.clone();
            let fetched = fetched.clone();
            let results = dynamic(move || {
                let term = query.get().trim().to_lowercase();
                if term.is_empty() {
                    return note(|| "Select a file to try first within the provider limit.".into())
                        .into_element();
                }
                let matches: Vec<_> = pending
                    .iter()
                    .filter(|(key, label)| {
                        key.to_lowercase().contains(&term) || label.to_lowercase().contains(&term)
                    })
                    .collect();
                let mut list = view().gap(px(6.0));
                if matches.is_empty() {
                    list = list.child(note(|| "No pending files match.".into()));
                }
                if matches.len() > 3 {
                    list = list.child(note(|| {
                        "Showing three matches. Type more to narrow the list.".into()
                    }));
                }
                for (index, (key, label)) in matches.into_iter().take(3).enumerate() {
                    let selected = key.clone();
                    let fetched = fetched.clone();
                    let title = if label.is_empty() {
                        key.clone()
                    } else {
                        format!("{label} · {key}")
                    };
                    let subject = format!("{name} · {title}");
                    let sync = named_button(
                        &subject,
                        || "Sync first".into(),
                        id_for(&format!("sync-file-{index}"), id),
                        || false,
                        move || due && accounts.allowed(),
                        None,
                        move || {
                            selection.more.set(None);
                            accounts.sync_now(id, fetched.clone(), Some(selected.clone()));
                        },
                    );
                    list = list.child(
                        view()
                            .flex_row()
                            .gap(px(8.0))
                            .items_center()
                            .child(view().flex_1().child(text(title).text_size(px(SMALL))))
                            .child(sync),
                    );
                }
                list.into_element()
            });
            view()
                .w_full()
                .gap(px(6.0))
                .child(field(
                    "Find a pending file",
                    id_for("find-file", id),
                    query,
                    false,
                    "File name or ID",
                    || {},
                ))
                .child(results)
        },
    )
}
