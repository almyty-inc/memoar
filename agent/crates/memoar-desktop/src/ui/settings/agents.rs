//! Connect your agents: memoar's MCP server and skill for each agent, as
//! `memoar integrate` installs them, with each change shown before it is
//! made.

use nsh_core::ui::FontWeight;
use nsh_core::ui::prelude::*;

use super::{frame, line};
use crate::controller::Controller;
use crate::setup::agents::{AgentRow, Link, Plan};
use crate::setup_ctl::Loaded;
use crate::ui::agents::mark;
use crate::ui::controls::{button, named_button, switch};
use crate::ui::look::look;
use crate::ui::style::{BASE, SMALL, below, row, section};

pub(super) fn page(ctl: Controller) -> impl IntoElement {
    let setup = ctl.setup;
    let body = dynamic(move || {
        if let Some(plan) = setup.plan.get() {
            return preview(ctl, plan).into_element();
        }
        match setup.agents.get() {
            Loaded::Loading => {
                line(|| "Looking for agents on this computer.".to_owned()).into_element()
            }
            Loaded::Failed(why) => line(move || why.clone()).into_element(),
            Loaded::Ready(rows) => list(ctl, rows).into_element(),
        }
    });
    frame(
        ctl,
        "Connect your agents",
        "A connected agent can search your archive and save to it. memoar adds its MCP server to the agent's settings and installs its skill.",
        body,
    )
}

fn missing_program() -> impl IntoElement {
    text(
        "The memoar command is not installed on this computer. Agents start it to reach your archive, so install it first, then come back to this page.",
    )
    .test_id("no-program")
    .text_size(px(BASE))
    .line_height(px(19.0))
    .text_color(look().warning)
}

fn list(ctl: Controller, rows: Vec<AgentRow>) -> impl IntoElement {
    let setup = ctl.setup;
    let program = setup.program.get().flatten().is_some();
    let waiting: Vec<String> = rows
        .iter()
        .filter(|row| row.found && row.link == Link::NotConnected)
        .map(|row| row.id.clone())
        .collect();
    let updates: Vec<_> = rows
        .iter()
        .filter(|row| row.link == Link::Outdated)
        .map(|row| row.id.clone())
        .collect();
    let any = !waiting.is_empty();
    let mut list = view();
    for (index, agent) in rows.into_iter().enumerate() {
        list = list.child(agent_row(ctl, index == 0, agent, program));
    }
    view()
        .child(when(!program, missing_program))
        .child(
            view()
                .flex_row()
                .items_center()
                .mt(px(if program { 0.0 } else { 12.0 }))
                .gap(px(8.0))
                .child(view().flex_1().child(section("Agents")))
                .children((!updates.is_empty()).then(|| {
                    button(
                        || "Update all".to_owned(),
                        "update-all",
                        || false,
                        move || program && !setup.working.get(),
                        None,
                        move || ctl.plan_agents(updates.clone(), true),
                    )
                }))
                .child(button(
                    || "Connect new agents".to_owned(),
                    "connect-all",
                    || true,
                    move || program && any && !setup.working.get(),
                    None,
                    move || ctl.plan_agents(waiting.clone(), true),
                )),
        )
        .child(below(6.0, list))
}

fn agent_row(ctl: Controller, first: bool, agent: AgentRow, program: bool) -> impl IntoElement {
    let l = look();
    let on = agent.link != Link::NotConnected;
    let id = agent.id.clone();
    let words = agent.words();
    let about = view()
        .flex_1()
        .gap(px(2.0))
        .child(
            text(agent.name.clone())
                .text_size(px(14.0))
                .font_weight(FontWeight::MEDIUM),
        )
        .child(text(words).text_size(px(SMALL)).text_color(l.text_2));
    if agent.link == Link::Outdated {
        let remove = id.clone();
        let enabled = move || program && !ctl.setup.working.get();
        return row(first)
            .child(mark(&agent.name, 22.0))
            .child(about)
            .child(named_button(
                &agent.name,
                || "Update".into(),
                &format!("update-{id}"),
                || false,
                enabled,
                None,
                move || ctl.plan_agents(vec![id.clone()], true),
            ))
            .child(named_button(
                &agent.name,
                || "Disconnect".into(),
                &format!("disconnect-{remove}"),
                || false,
                enabled,
                None,
                move || ctl.plan_agents(vec![remove.clone()], false),
            ));
    }
    let press = move || {
        if program && !ctl.setup.working.get() {
            ctl.plan_agents(vec![id.clone()], !on);
        }
    };
    row(first)
        .child(mark(&agent.name, 22.0))
        .child(about)
        .child(switch(
            format!("Connect {}", agent.name),
            &format!("agent-{}", agent.id),
            move || on,
            press,
        ))
}

/// The change, file by file, with Apply and Cancel.
fn preview(ctl: Controller, plan: Plan) -> impl IntoElement {
    let l = look();
    let setup = ctl.setup;
    let mut files = view();
    for (index, file) in plan.files.iter().enumerate() {
        files = files.child(
            row(index == 0).child(
                view()
                    .flex_1()
                    .gap(px(2.0))
                    .child(
                        text(file.path.clone())
                            .text_size(px(12.5))
                            .font_family(crate::ui::brand::MONO),
                    )
                    .child(
                        text(file.action.clone())
                            .text_size(px(SMALL))
                            .text_color(l.text_2),
                    ),
            ),
        );
    }
    let mut notes = view();
    for note in plan.notes.clone() {
        notes = notes.child(below(6.0, line(move || note.clone())));
    }
    let changes = plan.changes_anything();
    view()
        .test_id("plan")
        .child(section("What this changes"))
        .child(
            text(plan.heading())
                .text_size(px(15.0))
                .font_weight(FontWeight::SEMIBOLD),
        )
        .child(below(8.0, files))
        .child(notes)
        .child(when(!changes, || {
            below(8.0, line(|| "Nothing needs to change.".to_owned()))
        }))
        .child(
            view()
                .mt(px(14.0))
                .flex_row()
                .gap(px(8.0))
                .child(button(
                    || "Apply".to_owned(),
                    "apply-change",
                    || true,
                    move || changes && !setup.working.get(),
                    None,
                    move || ctl.apply_plan(),
                ))
                .child(button(
                    || "Cancel".to_owned(),
                    "cancel-change",
                    || false,
                    || true,
                    None,
                    move || setup.plan.set(None),
                )),
        )
}
