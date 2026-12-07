//! Capture rules: how far back capture reaches, the projects it leaves out,
//! and the free space it keeps, as `memoar policy` sets them.

use nsh_core::ui::FontWeight;
use nsh_core::ui::prelude::*;

use super::{frame, line};
use crate::controller::Controller;
use crate::setup::rules::{Change, REACH, Rules};
use crate::setup_ctl::Loaded;
use crate::ui::controls::{button, field, segment};
use crate::ui::look::look;
use crate::ui::style::{below, row, section};

pub(super) fn page(ctl: Controller) -> impl IntoElement {
    let setup = ctl.setup;
    let glob = signal(String::new());
    let reserve = signal(String::new());
    let body = dynamic(move || match setup.rules.get() {
        Loaded::Loading => line(|| "Reading the capture rules.".to_owned()).into_element(),
        Loaded::Failed(why) => line(move || why.clone()).into_element(),
        Loaded::Ready(rules) => form(ctl, rules, glob, reserve).into_element(),
    });
    frame(
        ctl,
        "Capture rules",
        "What capture takes from this computer. A change applies from the next capture.",
        body,
    )
}

fn form(
    ctl: Controller,
    rules: Rules,
    glob: Signal<String>,
    reserve: Signal<String>,
) -> impl IntoElement {
    let idle = move || !ctl.setup.working.get();
    let chosen = rules.reach();
    let mut reach = view()
        .flex_row()
        .p(px(3.0))
        .gap(px(3.0))
        .rounded(px(11.0))
        .bg(look().inset);
    for (index, (words, value)) in REACH.into_iter().enumerate() {
        reach = reach.child(segment(
            words,
            ["reach-30d", "reach-90d", "reach-1y", "reach-all"][index],
            move || chosen == Some(index),
            idle,
            move || ctl.change_rules(Change::Reach(value.to_owned())),
        ));
    }
    let reach_words = rules.reach_words();
    let mut excluded = view();
    for (index, pattern) in rules.exclude.iter().cloned().enumerate() {
        let kept = pattern.clone();
        excluded = excluded.child(
            row(index == 0)
                .child(
                    text(pattern)
                        .text_size(px(12.5))
                        .font_family(crate::ui::brand::MONO)
                        .flex_1(),
                )
                .child(button(
                    || "Remove".to_owned(),
                    &format!("keep-{index}"),
                    || false,
                    idle,
                    None,
                    move || ctl.change_rules(Change::Keep(kept.clone())),
                )),
        );
    }
    let none_left_out = rules.exclude.is_empty();
    let add = move || {
        ctl.change_rules(Change::Exclude(glob.get()));
        glob.set(String::new());
    };
    let keep_free = move || {
        ctl.change_rules(Change::Reserve(reserve.get()));
        reserve.set(String::new());
    };
    let reserve_words = rules.reserve_words();
    view()
        .child(section("How far back"))
        .child(reach)
        .child(below(6.0, line(move || reach_words.clone())))
        .child(below(22.0, section("Projects left out")))
        .child(when(none_left_out, || {
            line(|| "None. Every project is captured.".to_owned())
        }))
        .child(excluded)
        .child(below(
            8.0,
            field(
                "Leave out a folder or pattern",
                "exclude",
                glob,
                false,
                "/private/tmp/** or **/scratch/**",
                add,
            ),
        ))
        .child(below(
            8.0,
            view().flex_row().child(button(
                || "Leave out".to_owned(),
                "add-exclude",
                || false,
                idle,
                None,
                add,
            )),
        ))
        .child(below(22.0, section("Disk space to keep free")))
        .child(
            text(reserve_words)
                .test_id("reserve")
                .text_size(px(14.0))
                .font_weight(FontWeight::MEDIUM),
        )
        .child(below(
            8.0,
            field(
                "Keep this much free",
                "reserve",
                reserve,
                false,
                "5 GB, or default",
                keep_free,
            ),
        ))
        .child(below(
            8.0,
            view().flex_row().child(button(
                || "Save".to_owned(),
                "save-reserve",
                || false,
                idle,
                None,
                keep_free,
            )),
        ))
}
