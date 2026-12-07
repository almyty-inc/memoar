//! Check setup: `memoar doctor`'s checks, in plain words, with what to do
//! about each one that did not pass.

use nsh_core::ui::FontWeight;
use nsh_core::ui::prelude::*;

use super::{frame, line};
use crate::controller::Controller;
use crate::setup::checkup::{Check, Checkup, Outcome};
use crate::setup_ctl::Loaded;
use crate::ui::controls::button;
use crate::ui::look::look;
use crate::ui::style::{BASE, SMALL, below, row};

pub(super) fn page(ctl: Controller) -> impl IntoElement {
    let setup = ctl.setup;
    let running = move || setup.checkup.get() == Some(Loaded::Loading);
    let results = dynamic(move || match setup.checkup.get() {
        None => view().into_element(),
        Some(Loaded::Loading) => {
            line(|| "Checking. This asks the archive too, so it can take a moment.".to_owned())
                .into_element()
        }
        Some(Loaded::Failed(why)) => line(move || why.clone()).into_element(),
        Some(Loaded::Ready(checkup)) => report(checkup).into_element(),
    });
    let body = view()
        .child(view().flex_row().child(button(
            move || {
                if running() {
                    "Checking".to_owned()
                } else {
                    "Check setup".to_owned()
                }
            },
            "run-checkup",
            || true,
            move || !running(),
            None,
            move || ctl.run_checkup(),
        )))
        .child(below(16.0, results));
    frame(
        ctl,
        "Check setup",
        "Checks this computer's setup and its connection to the archive, and says how to fix what does not work.",
        body,
    )
}

fn report(checkup: Checkup) -> impl IntoElement {
    let summary = checkup.summary();
    let mut list = view();
    for (index, check) in checkup.checks.into_iter().enumerate() {
        list = list.child(check_row(index == 0, check));
    }
    view()
        .child(
            text(summary)
                .test_id("checkup-summary")
                .text_size(px(15.0))
                .font_weight(FontWeight::SEMIBOLD),
        )
        .child(below(8.0, list))
}

fn check_row(first: bool, check: Check) -> impl IntoElement {
    let l = look();
    let tone = match check.outcome {
        Outcome::Passed => l.ok,
        Outcome::Failed => l.danger,
        Outcome::NotChecked => l.warning,
    };
    let mut about = view().flex_1().gap(px(3.0)).child(
        text(check.title)
            .text_size(px(14.0))
            .font_weight(FontWeight::MEDIUM),
    );
    if check.outcome != Outcome::Passed && !check.detail.is_empty() {
        about = about.child(text(check.detail).text_size(px(SMALL)).text_color(l.text_2));
    }
    if let Some(fix) = check.fix {
        about = about.child(text(fix).text_size(px(BASE)).line_height(px(18.0)));
    }
    row(first)
        .test_id(&format!("check-{}", check.name))
        .items_start()
        .child(about)
        .child(
            text(check.outcome.words())
                .text_size(px(SMALL))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(tone),
        )
}
