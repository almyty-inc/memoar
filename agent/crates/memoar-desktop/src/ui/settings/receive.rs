//! Continue here: whether this computer receives the sessions sent to it
//! with "Continue in another agent", which the app does by running
//! `memoar listen` while it is open.

use nsh_core::ui::FontWeight;
use nsh_core::ui::prelude::*;

use super::frame;
use crate::controller::Controller;
use crate::setup::receive::Receiving;
use crate::ui::controls::switch;
use crate::ui::look::look;
use crate::ui::style::{BASE, below, row};

pub(super) fn page(ctl: Controller) -> impl IntoElement {
    let setup = ctl.setup;
    let on = move || setup.receive_on.get();
    let label = "Receive sessions sent to this computer";
    let l = look();
    let tone = move || match setup.receiving.get() {
        Receiving::Listening => l.ok,
        Receiving::Retrying(_) | Receiving::Elsewhere(_) => l.warning,
        Receiving::Off | Receiving::SignedOut => l.text_2,
    };
    let body = view()
        .child(
            row(true)
                .child(
                    text(label)
                        .text_size(px(14.0))
                        .font_weight(FontWeight::MEDIUM)
                        .flex_1(),
                )
                .child(switch(label, "receive", on, move || ctl.set_receive(!on()))),
        )
        .child(below(
            10.0,
            text(move || setup.receiving.get().words())
                .test_id("receiving")
                .text_size(px(BASE))
                .line_height(px(19.0))
                .font_weight(FontWeight::MEDIUM)
                .text_color(tone),
        ));
    frame(
        ctl,
        "Continue here",
        "In the web app, \"Continue in another agent\" sends a session to a computer. While this app is open and signed in, it writes the sessions sent here where the agent you chose reads them.",
        body,
    )
}
