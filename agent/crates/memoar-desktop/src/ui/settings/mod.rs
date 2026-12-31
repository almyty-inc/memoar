//! Settings: what a person sets up on this computer, one simple page each,
//! reached from the status screen and from the menu bar's "Settings…".

mod agents;
mod checkup;
mod privacy;
mod receive;
mod rules;
mod server;
mod sources;

use nsh_core::ui::FontWeight;
use nsh_core::ui::prelude::*;

use super::controls::button;
use super::look::{look, motion};
use super::page::page_with;
use super::style::{BASE, below, maybe, row, title};
use crate::controller::Controller;
use crate::setup_ctl::Route;

pub(crate) use server::found_text;

/// One entry of the settings list: where it goes, its id, title and line.
const PAGES: [(Route, &str, &str, &str); 7] = [
    (
        Route::Server,
        "open-server",
        "Server",
        "The archive this computer uploads to.",
    ),
    (
        Route::Agents,
        "open-agents",
        "Connect your agents",
        "Let agents search and save to your archive.",
    ),
    (
        Route::Sources,
        "open-sources",
        "Sources",
        "The agents whose sessions are captured here.",
    ),
    (
        Route::Privacy,
        "open-privacy",
        "Privacy",
        "What is masked before anything is uploaded.",
    ),
    (
        Route::Rules,
        "open-rules",
        "Capture rules",
        "How far back, which projects, and disk space.",
    ),
    (
        Route::Receive,
        "open-receive",
        "Continue here",
        "Receive sessions sent to this computer.",
    ),
    (
        Route::Checkup,
        "open-checkup",
        "Check setup",
        "Find out what works and what to fix.",
    ),
];

pub(crate) fn screen(ctl: Controller) -> impl IntoElement {
    let route = computed(move || ctl.route.get());
    let shows = move |page: Route| move || route.get() == page;
    view()
        .flex_1()
        .child(when(shows(Route::Menu), move || menu(ctl)))
        .child(when(shows(Route::Server), move || server::page(ctl)))
        .child(when(shows(Route::Agents), move || agents::page(ctl)))
        .child(when(shows(Route::Sources), move || sources::page(ctl)))
        .child(when(shows(Route::Privacy), move || privacy::page(ctl)))
        .child(when(shows(Route::Rules), move || rules::page(ctl)))
        .child(when(shows(Route::Receive), move || receive::page(ctl)))
        .child(when(shows(Route::Checkup), move || checkup::page(ctl)))
}

/// A row of the list that opens a page.
fn entry(
    ctl: Controller,
    first: bool,
    page: (Route, &'static str, &'static str, &'static str),
) -> impl IntoElement {
    let (route, id, name, line) = page;
    let l = look();
    row(first)
        .test_id(id)
        .role(|| AccessibilityRole::Button)
        .label(move || name.to_owned())
        .focus(super::controls::focused)
        .hover(move |style| style.bg(l.inset))
        .transition_colors()
        .duration(motion())
        .on_press(move || ctl.open(route))
        .child(
            view()
                .flex_1()
                .gap(px(2.0))
                .child(
                    text(name)
                        .text_size(px(14.0))
                        .font_weight(FontWeight::SEMIBOLD),
                )
                .child(text(line).text_size(px(BASE)).text_color(l.text_2)),
        )
        .child(text("›").text_size(px(18.0)).text_color(l.text_2))
}

fn menu(ctl: Controller) -> impl IntoElement {
    let confirm = signal(false);
    let mut list = view();
    for (index, page) in PAGES.into_iter().enumerate() {
        list = list.child(entry(ctl, index == 0, page));
    }
    list = list.child(startup(ctl));
    let sign_out = button(
        move || {
            if confirm.get() {
                "Confirm sign out"
            } else {
                "Sign out…"
            }
            .into()
        },
        "sign-out",
        || false,
        move || !ctl.busy.get() && !ctl.accounts.importing(),
        None,
        move || {
            if confirm.get() {
                ctl.sign_out()
            } else {
                confirm.set(true)
            }
        },
    );
    let warning = when(
        move || confirm.get(),
        || {
            super::style::note(|| {
                "Sign out of Memoar on this computer? The CLI will also sign out. Uploaded chats stay in your archive.".into()
            })
        },
    );
    let cancel = when(
        move || confirm.get(),
        move || {
            button(
                || "Cancel".into(),
                "cancel-sign-out",
                || false,
                || true,
                None,
                move || confirm.set(false),
            )
        },
    );
    let actions = view()
        .flex_row()
        .gap(px(8.0))
        .child(sign_out)
        .child(cancel)
        .child(view().flex_1())
        .child(done(ctl));
    page_with(
        view().child(title("Settings")).child(below(16.0, list)),
        view().gap(px(8.0)).child(warning).child(actions),
    )
}

fn startup(ctl: Controller) -> impl IntoElement {
    let enabled = signal(None::<bool>);
    let problem = signal(None::<String>);
    let busy = signal(false);
    let update = move |want: Option<bool>| {
        if busy.get() {
            return;
        }
        busy.set(true);
        problem.set(None);
        spawn(async move {
            match blocking(move || match want {
                Some(on) => crate::autostart::set(on),
                None => crate::autostart::enabled(),
            })
            .await
            {
                Ok(Ok(value)) => enabled.set(Some(value)),
                Ok(Err(message)) => problem.set(Some(message)),
                Err(err) => problem.set(Some(err.to_string())),
            }
            busy.set(false);
        });
    };
    update(None);
    let managed =
        move || ctl.status.get().is_some_and(|s| s.cli_service) && enabled.get() == Some(false);
    row(false)
        .child(
            view()
                .flex_1()
                .gap(px(2.0))
                .child(
                    text("Open Memoar at login")
                        .text_size(px(14.0))
                        .font_weight(FontWeight::SEMIBOLD),
                )
                .child(line(move || {
                    problem.get().unwrap_or_else(|| {
                        if managed() {
                            "The Memoar CLI already syncs at login."
                        } else {
                            "Sync in the background when you sign in to this computer."
                        }
                        .to_owned()
                    })
                })),
        )
        .child(dynamic(move || {
            if busy.get() {
                return text(if enabled.get().is_some() {
                    "Saving…"
                } else {
                    "Checking…"
                })
                .into_element();
            }
            let Some(on) = enabled.get() else {
                return text("Unavailable").into_element();
            };
            if managed() {
                return text("Managed by CLI").into_element();
            }
            super::controls::switch(
                "Open Memoar at login",
                "open-at-login",
                move || on,
                move || update(Some(!on)),
            )
            .into_element()
        }))
}

fn done(ctl: Controller) -> impl IntoElement {
    button(
        || "Done".to_owned(),
        "settings-done",
        || true,
        || true,
        None,
        move || ctl.route.set(Route::Home),
    )
}

/// What the last change did, or why it did not.
fn said(ctl: Controller) -> impl IntoElement {
    let setup = ctl.setup;
    view()
        .child(maybe(14.0, move || {
            setup.outcome.get().map(|said| {
                text(said)
                    .test_id("outcome")
                    .text_size(px(BASE))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(look().ok)
            })
        }))
        .child(maybe(14.0, move || {
            setup.problem.get().map(|why| {
                text(why)
                    .test_id("problem")
                    .text_size(px(BASE))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(look().danger)
            })
        }))
}

/// A settings page: its title, a line about it, its body, and the way back.
fn frame(
    ctl: Controller,
    heading: &'static str,
    intro: &'static str,
    body: impl IntoElement,
) -> impl IntoElement {
    let content = view()
        .child(title(heading))
        .child(below(6.0, super::style::note(move || intro.to_owned())))
        .child(said(ctl))
        .child(below(18.0, body));
    let actions = view()
        .flex_row()
        .justify_between()
        .child(button(
            || "Back".to_owned(),
            "back",
            || false,
            || true,
            None,
            move || {
                ctl.open(
                    if ctl.route.get() == Route::Sources && ctl.setup.sources_from_home.get() {
                        Route::Home
                    } else {
                        Route::Menu
                    },
                )
            },
        ))
        .child(done(ctl));
    page_with(content, actions)
}

/// A line of secondary text that changes.
fn line(words: impl Fn() -> String + 'static) -> impl IntoElement {
    super::style::note(words)
}
