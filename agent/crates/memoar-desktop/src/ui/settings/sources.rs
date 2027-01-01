//! Sources: the stores capture reads, each on or off, as `memoar sources`
//! lists and changes them.

use nsh_core::ui::FontWeight;
use nsh_core::ui::prelude::*;

use super::{frame, line};
use crate::controller::Controller;
use crate::setup::sources::SourceRow;
use crate::setup_ctl::Loaded;
use crate::ui::controls::{button, switch};
use crate::ui::look::look;
use crate::ui::style::{SMALL, row};

pub(super) fn page(ctl: Controller) -> impl IntoElement {
    let setup = ctl.setup;
    let show_missing = signal(false);
    let body = dynamic(move || {
        // Status already knows detected agents. Show them while the full
        // source catalogue loads, including sources that are not installed.
        let (rows, scanning) = match setup.sources.get() {
            Loaded::Loading => (
                ctl.status.get().and_then(|s| s.stores).unwrap_or_default(),
                true,
            ),
            Loaded::Failed(why) => return line(move || why.clone()).into_element(),
            Loaded::Ready(rows) => (rows, false),
        };
        let (found, missing): (Vec<_>, Vec<_>) = rows.into_iter().partition(|s| s.found);
        let mut list = crate::ui::style::group();
        let empty = found.is_empty();
        for (index, source) in found.into_iter().enumerate() {
            list = list.child(source_row(ctl, index == 0, source));
        }
        if scanning {
            return list
                .child(line(move || {
                    if empty {
                        "Looking for session stores…".into()
                    } else {
                        "Checking for other sources…".into()
                    }
                }))
                .into_element();
        }
        if empty {
            list = list.child(line(|| "No local session stores found.".into()));
        }
        if !missing.is_empty() {
            let count = missing.len();
            list = list.child(view().mt(px(12.0)).flex_row().child(button(
                move || {
                    if show_missing.get() {
                        "Hide undetected sources".into()
                    } else {
                        format!("Show undetected sources ({count})")
                    }
                },
                "show-undetected",
                || false,
                || true,
                None,
                move || show_missing.set(!show_missing.get()),
            )));
            if show_missing.get() {
                for (index, source) in missing.into_iter().enumerate() {
                    list = list.child(source_row(ctl, index == 0, source));
                }
            }
        }
        list.into_element()
    });
    frame(
        ctl,
        "Sources",
        "Sync session history from these agents. Project files and generated documents stay on this computer.",
        body,
    )
}

fn source_row(ctl: Controller, first: bool, source: SourceRow) -> impl IntoElement {
    let l = look();
    let on = source.on;
    let (id, name) = (source.id.clone(), source.name.clone());
    let detail = if source.found {
        let count = ctl
            .status
            .get()
            .and_then(|s| s.agents.into_iter().find(|agent| agent.name == source.name))
            .map_or(0, |agent| agent.sessions);
        match (on, count) {
            (false, _) => "Sync off".to_owned(),
            (true, 0) => "No session files yet".to_owned(),
            (true, 1) => "1 session file".to_owned(),
            (true, n) => format!("{n} session files"),
        }
    } else {
        source.words().to_owned()
    };
    let about = view()
        .flex_1()
        .gap(px(2.0))
        .child(
            text(source.name.clone())
                .text_size(px(14.0))
                .font_weight(FontWeight::MEDIUM),
        )
        .child(text(detail).text_size(px(SMALL)).text_color(l.text_2));
    row(first)
        .opacity(if source.found { 1.0_f32 } else { 0.7_f32 })
        .child(crate::ui::brand::provider_mark(&source.name))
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
