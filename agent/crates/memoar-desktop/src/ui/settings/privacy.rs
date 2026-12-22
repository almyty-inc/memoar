//! Privacy: what is masked before upload, as `memoar redaction` sets it.
//!
//! A first sign-in masks secrets only, and nobody should have to edit
//! `config.json` to choose otherwise.

use nsh_core::ui::FontWeight;
use nsh_core::ui::prelude::*;

use super::frame;
use crate::capture::Redaction;
use crate::controller::Controller;
use crate::ui::controls::switch;
use crate::ui::style::{maybe, note, row, section};

pub(super) fn page(ctl: Controller) -> impl IntoElement {
    frame(
        ctl,
        "Privacy",
        "Masks apply to new captures, including chat imports and uploaded file paths. Local originals stay on this computer. Changing a mask does not erase older uploads.",
        view().child(masks(ctl)).child(maybe(12.0, move || {
            ctl.notice.get().map(|notice| note(move || notice.clone()))
        })),
    )
}

/// The three masks, each with its switch.
fn masks(ctl: Controller) -> impl IntoElement {
    let current = move || {
        ctl.status
            .get()
            .and_then(|status| status.redaction)
            .unwrap_or_default()
    };
    let toggle = move |change: fn(&mut Redaction)| {
        let mut next = current();
        change(&mut next);
        ctl.set_redaction(next);
    };
    view().child(section("Masked before upload")).child(
        view()
            .child(mask(
                true,
                "Secrets such as keys and tokens",
                "mask-secrets",
                move || current().secrets,
                move || toggle(|next| next.secrets = !next.secrets),
            ))
            .child(mask(
                false,
                "Email addresses",
                "mask-email",
                move || current().email_addresses,
                move || toggle(|next| next.email_addresses = !next.email_addresses),
            ))
            .child(mask(
                false,
                "Home directory paths",
                "mask-home",
                move || current().home_paths,
                move || toggle(|next| next.home_paths = !next.home_paths),
            )),
    )
}

fn mask(
    first: bool,
    label: &'static str,
    id: &'static str,
    on: impl Fn() -> bool + Copy + 'static,
    press: impl Fn() + 'static,
) -> impl IntoElement {
    row(first)
        .child(
            text(label)
                .text_size(px(14.0))
                .font_weight(FontWeight::MEDIUM)
                .flex_1(),
        )
        .child(switch(label, id, on, press))
}
