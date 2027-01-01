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
        let automatic = ctl.status.get().and_then(|s| s.auto_sources);
        let description = match automatic {
            Some(true) => "Sync new coding agents when detected. Individual exclusions stay off.",
            Some(false) => "New agents appear in Sources. Turn them on individually.",
            None => "Current defaults vary by agent. Choose how to handle newly detected agents.",
        };
        let choose = move |on| ctl.set_source("auto".into(), on, "automatic source sync".into());
        let mut preference = row(true).child(
            view()
                .flex_1()
                .gap(px(3.0))
                .child(
                    text("Automatically sync coding agents")
                        .text_size(px(14.0))
                        .font_weight(FontWeight::MEDIUM),
                )
                .child(
                    text(description)
                        .text_size(px(SMALL))
                        .text_color(look().text_2),
                ),
        );
        if let Some(on) = automatic {
            preference = preference.child(switch(
                "Automatically sync coding agents",
                "source-auto",
                move || on,
                move || choose(!on),
            ));
        } else {
            preference = preference
                .child(button(
                    || "Manual".into(),
                    "auto-manual",
                    || false,
                    move || !setup.working.get(),
                    None,
                    move || choose(false),
                ))
                .child(button(
                    || "Automatic".into(),
                    "auto-enable",
                    || false,
                    move || !setup.working.get(),
                    None,
                    move || choose(true),
                ));
        }
        let mut list = crate::ui::style::group().child(preference);
        let empty = found.is_empty();
        for source in found {
            list = list.child(source_row(ctl, false, source));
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
            list = list.child(view().py(px(10.0)).flex_row().child(button(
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
        "Turning off a source stops new uploads. Sessions already in your archive stay there.",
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
