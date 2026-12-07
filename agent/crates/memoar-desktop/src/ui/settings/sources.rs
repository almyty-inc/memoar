//! Sources: the stores capture reads, each on or off, as `memoar sources`
//! lists and changes them.

use nsh_core::ui::FontWeight;
use nsh_core::ui::prelude::*;

use super::{frame, line};
use crate::controller::Controller;
use crate::setup::sources::SourceRow;
use crate::setup_ctl::Loaded;
use crate::ui::agents::mark;
use crate::ui::controls::switch;
use crate::ui::look::look;
use crate::ui::style::{SMALL, row};

pub(super) fn page(ctl: Controller) -> impl IntoElement {
    let setup = ctl.setup;
    let body = dynamic(move || match setup.sources.get() {
        Loaded::Loading => line(|| "Looking for session stores.".to_owned()).into_element(),
        Loaded::Failed(why) => line(move || why.clone()).into_element(),
        Loaded::Ready(rows) => {
            let mut list = view();
            for (index, source) in rows.into_iter().enumerate() {
                list = list.child(source_row(ctl, index == 0, source));
            }
            list.into_element()
        }
    });
    frame(
        ctl,
        "Sources",
        "memoar captures sessions from every agent it finds here. Turn one off to leave its sessions out from the next capture on.",
        body,
    )
}

fn source_row(ctl: Controller, first: bool, source: SourceRow) -> impl IntoElement {
    let l = look();
    let on = source.on;
    let (id, name) = (source.id.clone(), source.name.clone());
    let about = view()
        .flex_1()
        .gap(px(2.0))
        .child(
            text(source.name.clone())
                .text_size(px(14.0))
                .font_weight(FontWeight::MEDIUM),
        )
        .child(
            text(source.words())
                .text_size(px(SMALL))
                .text_color(l.text_2),
        );
    row(first)
        .opacity(if source.found { 1.0_f32 } else { 0.7_f32 })
        .child(mark(&source.name, 22.0))
        .child(about)
        .child(switch(
            format!("Capture {}", source.name),
            &format!("source-{}", source.id),
            move || on,
            move || {
                if !ctl.setup.working.get() {
                    ctl.set_source(id.clone(), !on, name.clone());
                }
            },
        ))
}
