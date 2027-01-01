//! Server: the archive this computer uploads to, where "Open archive in browser" goes,
//! and moving to another archive.

use nsh_core::ui::FontWeight;
use nsh_core::ui::prelude::*;

use super::{frame, line};
use crate::controller::Controller;
use crate::server::{self, Found};
use crate::ui::controls::{button, field};
use crate::ui::look::look;
use crate::ui::style::{BASE, below, fact, section};

pub(super) fn page(ctl: Controller) -> impl IntoElement {
    let endpoint = move || {
        ctl.status
            .get()
            .and_then(|status| status.endpoint)
            .unwrap_or_default()
    };
    let details = signal(false);
    let changing = signal(false);
    let body = view()
        .child(
            crate::ui::style::group().child(fact(true, "Syncing to", move || {
                let addr = endpoint();
                if server::is_hosted(&addr) {
                    "Memoar Cloud".to_owned()
                } else {
                    server::server_name(&addr)
                }
            })),
        )
        .child(below(
            12.0,
            view()
                .flex_row()
                .gap(px(8.0))
                .child(button(
                    move || {
                        if details.get() {
                            "Hide details".into()
                        } else {
                            "Connection details".into()
                        }
                    },
                    "archive-details",
                    || false,
                    || true,
                    None,
                    move || {
                        changing.set(false);
                        details.set(!details.get());
                    },
                ))
                .child(button(
                    move || {
                        if changing.get() {
                            "Cancel".into()
                        } else {
                            "Switch archive…".into()
                        }
                    },
                    "change-archive",
                    || false,
                    || true,
                    None,
                    move || {
                        ctl.setup.found.set(None);
                        details.set(false);
                        changing.set(!changing.get());
                    },
                )),
        ))
        .child(when(
            move || details.get(),
            move || below(16.0, connection(ctl)),
        ))
        .child(when(
            move || changing.get(),
            move || below(16.0, change(ctl)),
        ));
    frame(
        ctl,
        "Archive",
        "Where this computer saves your sessions.",
        body,
    )
}

fn connection(ctl: Controller) -> impl IntoElement {
    let endpoint = move || {
        ctl.status
            .get()
            .and_then(|s| s.endpoint)
            .unwrap_or_default()
    };
    let web = signal(untracked(|| ctl.web_url.get()));
    let save_web = move || ctl.set_web_url(&web.get());
    let custom = !server::is_hosted(&endpoint()) || !web.get().is_empty();
    crate::ui::style::group()
        .child(fact(true, "API address", endpoint))
        .child(fact(false, "Web app", move || {
            ctl.web_app().unwrap_or_default()
        }))
        .child(crate::ui::style::fact_id("Machine ID", move || {
            ctl.status
                .get()
                .and_then(|s| s.machine_id)
                .unwrap_or_default()
        }))
        .child(when(custom, move || {
            view()
                .gap(px(8.0))
                .py(px(12.0))
                .child(field(
                    "Custom web app address (optional)",
                    "web-url-setting",
                    web,
                    false,
                    "Use the default web app",
                    save_web,
                ))
                .child(view().flex_row().justify_end().child(button(
                    || "Save".to_owned(),
                    "save-web-url",
                    || false,
                    move || web.get() != ctl.web_url.get(),
                    None,
                    save_web,
                )))
        }))
}

/// Checking another server, then moving to it.
fn change(ctl: Controller) -> impl IntoElement {
    let setup = ctl.setup;
    let typed = signal(String::new());
    let web = signal(String::new());
    let checked = signal(None::<String>);
    let check = move || {
        if setup.working.get() || typed.get().trim().is_empty() {
            return;
        }
        checked.set(Some(typed.get()));
        ctl.check_server(typed.get());
    };
    let result = move || {
        if checked.get().as_ref() == Some(&typed.get()) {
            setup.found.get()
        } else {
            None
        }
    };
    let found = move || result().and_then(Result::ok);
    let same_archive = move || {
        found().is_some_and(|f| {
            ctl.status
                .get()
                .and_then(|s| s.endpoint)
                .is_some_and(|current| {
                    current.trim_end_matches('/') == f.endpoint.trim_end_matches('/')
                })
        })
    };
    view()
        .child(section("Switch archive"))
        .child(field(
            "New archive address",
            "new-server",
            typed,
            false,
            "memoar.example.com",
            check,
        ))
        .child(below(
            8.0,
            view().flex_row().child(button(
                move || {
                    if setup.working.get() {
                        "Checking".to_owned()
                    } else {
                        "Check".to_owned()
                    }
                },
                "check-server",
                || false,
                move || !setup.working.get() && !typed.get().trim().is_empty(),
                None,
                check,
            )),
        ))
        .child(dynamic(move || match result() {
            None => view().into_element(),
            Some(Ok(found)) => below(10.0, found_text(&found)).into_element(),
            Some(Err(why)) => below(
                10.0,
                text(why)
                    .test_id("server-problem")
                    .text_size(px(BASE))
                    .text_color(look().danger),
            )
            .into_element(),
        }))
        .child(when(same_archive,|| below(8.0,line(||"You’re already using this archive.".into()))))
        .child(when(move || found().is_some() && !same_archive(), move || {
            view()
                .child(below(
                    12.0,
                    field(
                        "Custom web app address (optional)",
                        "new-web-url",
                        web,
                        false,
                        "Leave empty to use the server's own address",
                        || {},
                    ),
                ))
                .child(below(
                    8.0,
                    line(|| {
                        "Switching signs you out on this computer. After you sign in, new uploads go to the selected archive."
                            .to_owned()
                    }),
                ))
                .child(below(
                    10.0,
                    view().flex_row().child(button(
                        || "Switch and sign in".to_owned(),
                        "switch-server",
                        || true,
                        move || !setup.working.get() && !ctl.busy.get() && !ctl.accounts.importing() && found().is_some() && !same_archive(),
                        None,
                        move || {
                            if let Some(found) = found() {
                                ctl.switch_server(found.endpoint, web.get());
                            }
                        },
                    )),
                ))
        }))
}

pub(crate) fn found_text(found: &Found) -> impl IntoElement {
    text(found.words())
        .test_id("server-found")
        .text_size(px(BASE))
        .font_weight(FontWeight::MEDIUM)
        .text_color(look().ok)
}
