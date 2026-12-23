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
    let web = signal(untracked(|| ctl.web_url.get()));
    let save_web = move || ctl.set_web_url(&web.get());
    let current = view()
        .child(fact(true, "Server", move || {
            server::server_name(&endpoint())
        }))
        .child(fact(false, "Address", endpoint))
        .child(fact(false, "Opens", move || {
            ctl.web_app().unwrap_or_default()
        }))
        .child(crate::ui::style::fact_id("Machine ID", move || {
            ctl.status
                .get()
                .and_then(|status| status.machine_id)
                .unwrap_or_default()
        }));
    let body = view()
        .child(current)
        .child(below(
            14.0,
            field(
                "Web app address, if your server has its own",
                "web-url-setting",
                web,
                false,
                "Leave empty to use the server's own address",
                save_web,
            ),
        ))
        .child(below(
            8.0,
            view().flex_row().child(button(
                || "Save".to_owned(),
                "save-web-url",
                || false,
                || true,
                None,
                save_web,
            )),
        ))
        .child(below(26.0, change(ctl)));
    frame(
        ctl,
        "Server",
        "memoar.dev is the hosted archive. To use an archive you run yourself, change the server here.",
        body,
    )
}

/// Checking another server, then moving to it.
fn change(ctl: Controller) -> impl IntoElement {
    let setup = ctl.setup;
    let typed = signal(String::new());
    let web = signal(String::new());
    let check = move || ctl.check_server(typed.get());
    let found = move || setup.found.get().and_then(Result::ok);
    view()
        .child(section("Change server"))
        .child(field(
            "Server address",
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
                move || !setup.working.get(),
                None,
                check,
            )),
        ))
        .child(dynamic(move || match setup.found.get() {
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
        .child(when(move || found().is_some(), move || {
            view()
                .child(below(
                    12.0,
                    field(
                        "Its web app address, optional",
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
                        "Switching signs this computer out of the current server and in to the new one in your browser. The next capture sends this computer's sessions to the new server."
                            .to_owned()
                    }),
                ))
                .child(below(
                    10.0,
                    view().flex_row().child(button(
                        || "Switch and sign in".to_owned(),
                        "switch-server",
                        || true,
                        || true,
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
