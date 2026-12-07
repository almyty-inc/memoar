//! The server on the sign-in screen: "Server: memoar.dev" with a way to
//! change it, which shows the address field, a check of what answers there,
//! and the web app's address.

use nsh_core::ui::FontWeight;
use nsh_core::ui::prelude::*;

use crate::controller::Controller;
use crate::server::{self, HOSTED_ENDPOINT};
use crate::ui::controls::{button, field};
use crate::ui::look::look;
use crate::ui::settings::found_text;
use crate::ui::style::{BASE, below};

pub(crate) fn server_choice(
    ctl: Controller,
    endpoint: Signal<String>,
    web_url: Signal<String>,
    changing: Signal<bool>,
    submit: impl Fn() + Copy + 'static,
) -> impl IntoElement {
    let setup = ctl.setup;
    setup.found.set(None);
    // A server that answered is signed in to at the address it answered on.
    effect(move || {
        if let Some(Ok(found)) = setup.found.get() {
            endpoint.set(found.endpoint);
        }
    });
    let l = look();
    let line = view()
        .flex_row()
        .items_center()
        .gap(px(10.0))
        .child(
            text(move || format!("Server: {}", server::server_name(&endpoint.get())))
                .test_id("server-name")
                .text_size(px(14.0))
                .font_weight(FontWeight::MEDIUM)
                .flex_1(),
        )
        .child(when(
            move || !changing.get(),
            move || {
                button(
                    || "Change".to_owned(),
                    "change-server",
                    || false,
                    || true,
                    None,
                    move || changing.set(true),
                )
            },
        ));
    let check = move || ctl.check_server(endpoint.get());
    let form = move || {
        view()
            .child(below(
                10.0,
                field(
                    "Server address",
                    "endpoint",
                    endpoint,
                    false,
                    "memoar.example.com",
                    submit,
                ),
            ))
            .child(
                view()
                    .mt(px(8.0))
                    .flex_row()
                    .gap(px(8.0))
                    .child(button(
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
                    ))
                    .child(button(
                        || "Use memoar.dev".to_owned(),
                        "use-hosted",
                        || false,
                        || true,
                        None,
                        move || {
                            endpoint.set(HOSTED_ENDPOINT.to_owned());
                            web_url.set(String::new());
                            setup.found.set(None);
                            changing.set(false);
                        },
                    )),
            )
            .child(dynamic(move || match setup.found.get() {
                None => view().into_element(),
                Some(Ok(found)) => below(8.0, found_text(&found)).into_element(),
                Some(Err(why)) => below(
                    8.0,
                    text(why)
                        .test_id("server-problem")
                        .text_size(px(BASE))
                        .text_color(l.danger),
                )
                .into_element(),
            }))
            .child(below(
                12.0,
                field(
                    "Web app address, optional",
                    "web-url",
                    web_url,
                    false,
                    "Leave empty to use the server's own address",
                    submit,
                ),
            ))
    };
    view().child(line).child(when(move || changing.get(), form))
}
