//! The sign-in screen: one small form with the same ways in as
//! `memoar login`, an email and password, an API key, or the browser.

use nsh_core::ui::prelude::*;

use super::brand::{endorsement, wordmark};
use super::controls::{button, field, segment};
use super::look::look;
use super::sign_in_server::server_choice;
use super::style::{below, failure_text, maybe, note, title};
use crate::account::Credentials;
use crate::controller::Controller;
use crate::server;

/// The form's width, centred in the window.
const WIDTH: f32 = 320.0;

pub(crate) fn screen(ctl: Controller) -> impl IntoElement {
    // `MEMOAR_ENDPOINT`, else the address this machine used last, else the
    // hosted one.
    let known = untracked(|| ctl.status.get().and_then(|status| status.endpoint));
    let start = server::starting_endpoint(&|name| std::env::var_os(name), known);
    // A server of the person's own shows its address, the hosted one a line.
    let changing = signal(!server::is_hosted(&start));
    let advanced = signal(!server::is_hosted(&start));
    let endpoint = signal(start);
    let email = signal(String::new());
    let password = signal(String::new());
    let api_key = signal(String::new());
    let with_key = signal(false);
    let web_url = signal(untracked(|| ctl.web_url.get()));
    let browser_wait = signal(false);

    let submit = move || {
        let credentials = if with_key.get() {
            Credentials::ApiKey(api_key.get())
        } else {
            Credentials::Password {
                email: email.get(),
                password: password.get(),
            }
        };
        browser_wait.set(false);
        ctl.sign_in(endpoint.get(), credentials, web_url.get());
    };
    // The web app's /device page, signed in there, approves this computer.
    let with_browser = move || {
        browser_wait.set(true);
        ctl.sign_in(
            endpoint.get(),
            Credentials::Browser { open_browser: true },
            web_url.get(),
        );
    };
    let idle = move || !ctl.signing_in.get();
    let l = look();

    let separator = move || view().flex_1().h(px(super::look::hair())).bg(l.rule);
    let browser = view()
        .mt(px(18.0))
        .gap(px(14.0))
        .child(button(
            move || {
                if ctl.signing_in.get() && browser_wait.get() {
                    "Waiting for the browser".to_owned()
                } else {
                    "Sign in with browser".to_owned()
                }
            },
            "sign-in-browser",
            || false,
            idle,
            None,
            with_browser,
        ))
        .child(
            view()
                .flex_row()
                .items_center()
                .gap(px(10.0))
                .child(separator())
                .child(note(|| "or".into()))
                .child(separator()),
        );
    let options = when(
        move || advanced.get(),
        move || {
            view()
                .child(below(
                    10.0,
                    server_choice(ctl, endpoint, web_url, changing, submit),
                ))
                .child(
                    view()
                        .mt(px(12.0))
                        .flex_row()
                        .p(px(3.0))
                        .gap(px(3.0))
                        .rounded(px(11.0))
                        .bg(l.inset)
                        .child(segment(
                            "Email and password",
                            "use-password",
                            move || !with_key.get(),
                            idle,
                            move || with_key.set(false),
                        ))
                        .child(segment(
                            "API key",
                            "use-api-key",
                            move || with_key.get(),
                            idle,
                            move || with_key.set(true),
                        )),
                )
        },
    );
    let more = button(
        move || {
            if advanced.get() {
                "Hide sign-in options"
            } else {
                "More sign-in options"
            }
            .into()
        },
        "more-sign-in",
        || false,
        idle,
        None,
        move || {
            with_key.set(false);
            advanced.set(!advanced.get());
        },
    );
    let sign_in = move || {
        view().w(px(WIDTH)).gap(px(8.0)).child(button(
            move || {
                if ctl.signing_in.get() && !browser_wait.get() {
                    "Signing in".to_owned()
                } else {
                    "Sign in".to_owned()
                }
            },
            "sign-in",
            || true,
            idle,
            None,
            submit,
        ))
    };
    let destination = when(
        move || !advanced.get(),
        move || {
            below(
                8.0,
                note(move || format!("Server: {}", server::server_name(&endpoint.get()))),
            )
        },
    );
    let form = view()
        .w(px(WIDTH))
        .child(wordmark(20.0))
        .child(below(16.0, title("Sign in to your archive")))
        .child(destination)
        .child(browser)
        .child(options)
        .child(when(
            move || !with_key.get(),
            move || {
                view()
                    .child(below(
                        12.0,
                        field("Email", "email", email, false, "you@example.com", submit),
                    ))
                    .child(below(
                        12.0,
                        field("Password", "password", password, true, "", submit),
                    ))
            },
        ))
        .child(when(
            move || with_key.get(),
            move || {
                below(
                    12.0,
                    field("API key", "api-key", api_key, true, "memoar_...", submit),
                )
            },
        ))
        .child(when(move||!advanced.get(), move||below(16.0,sign_in())))
        .child(below(12.0, view().items_center().child(more)))
        .child(maybe(12.0, move || {
            ctl.sign_in_error
                .get()
                .map(|failure| failure_text("sign-in-error", failure))
        }))
        .child(when(
            move || browser_wait.get() && ctl.signing_in.get(),
            move || {
                below(
                    12.0,
                    note(|| {
                        "Approve the sign-in in the browser window that opened. The request lasts ten minutes."
                            .to_owned()
                    }),
                )
            },
        ));

    let content = view()
        .items_center()
        .pt(move || px(if advanced.get() { 8.0 } else { 42.0 }))
        .child(form)
        .child(below(24.0, endorsement()));
    super::page::page_with_optional(
        content,
        move || advanced.get(),
        move || view().items_center().child(sign_in()),
    )
}
