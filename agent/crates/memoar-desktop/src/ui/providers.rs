//! Provider progress counts distinct files or chats on this computer.
use nsh_core::ui::FontWeight;
use nsh_core::ui::prelude::*;

use super::agents::mark;
use super::look::look;
use super::style::{BASE, SMALL, row};
use crate::account_sync::control::Activity;
use crate::account_sync::status;
use crate::controller::Controller;
use crate::setup_ctl::Route;

fn heading(
    ctl: Controller,
    name: &'static str,
    id: &'static str,
    route: Route,
) -> impl IntoElement {
    let action = if route == Route::ChatAccounts {
        "Manage accounts"
    } else {
        "Manage sources"
    };
    view()
        .flex_row()
        .items_center()
        .child(
            view().flex_1().child(
                text(name)
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_size(px(14.0)),
            ),
        )
        .child(
            view()
                .test_id(id)
                .role(|| AccessibilityRole::Button)
                .label(move || action.to_owned())
                .py(px(5.0))
                .on_press(move || ctl.open(route))
                .child(text(action).text_size(px(BASE)).text_color(look().primary)),
        )
}

fn progress(total: u64, sent: Option<u64>, unit: &str) -> String {
    let noun = if total == 1 {
        unit.to_owned()
    } else {
        format!("{unit}s")
    };
    match sent {
        None => format!("{total} {noun} saved"),
        Some(n) if n < total => format!("{n} of {total} {noun} uploaded"),
        Some(_) if total == 0 => format!("No {noun} yet"),
        _ => format!("{total} {noun} uploaded"),
    }
}

pub(super) fn overview(ctl: Controller) -> impl IntoElement {
    let l = look();
    view()
        .child(heading(
            ctl,
            "Chat accounts",
            "chat-accounts",
            Route::ChatAccounts,
        ))
        .child(dynamic(move || {
            let now = ctl.now.get();
            let mut list = view();
            let mut first = true;
            for service in ctl.accounts.views.get() {
                let state = &service.state;
                let line = match service.activity {
                    Activity::Idle if !state.connected => continue,
                    Activity::Idle => status::phrase(state, now),
                    Activity::CheckingSignIn => "Checking sign-in…".into(),
                    Activity::SigningIn => "Signing in…".into(),
                    Activity::Importing => "Importing…".into(),
                    Activity::Updating => "Updating…".into(),
                };
                let count = progress(
                    state.known.len() as u64,
                    service.uploaded.map(|n| n as u64),
                    "chat",
                );
                list = list.child(
                    row(first).child(mark(service.name, 28.0)).child(
                        view()
                            .flex_1()
                            .gap(px(2.0))
                            .child(
                                text(service.name)
                                    .text_size(px(BASE))
                                    .font_weight(FontWeight::SEMIBOLD),
                            )
                            .child(text(line).text_size(px(SMALL)).text_color(l.text_2))
                            .child(text(count).text_size(px(SMALL)))
                            .children(
                                status::files(state, service.uploaded_files)
                                    .map(|files| text(files).text_size(px(SMALL))),
                            ),
                    ),
                );
                first = false;
            }
            if first {
                list = list.child(
                    text("No accounts connected")
                        .text_size(px(SMALL))
                        .text_color(l.text_2),
                );
            }
            list.into_element()
        }))
        .child(view().mt(px(12.0)).child(heading(
            ctl,
            "Coding agents",
            "manage-sources",
            Route::Sources,
        )))
        .child(dynamic(move || {
            let s = ctl.status.get().unwrap_or_default();
            let mut entries = std::collections::BTreeMap::new();
            for agent in s.agents {
                entries.insert(agent.name, (agent.sessions, "History only"));
            }
            if let Some(stores) = s.stores {
                for source in stores.into_iter().filter(|v| v.found) {
                    let state = if !source.on {
                        "Off"
                    } else if ctl.paused.get() {
                        "Paused"
                    } else {
                        "On"
                    };
                    entries.entry(source.name).or_insert((0, state)).1 = state;
                }
            }
            let mut list = view();
            let mut entries: Vec<_> = entries.into_iter().collect();
            entries.sort_by_key(|(_, (_, state))| match *state {
                "On" | "Paused" => 0,
                "Off" => 1,
                _ => 2,
            });
            for (index, (name, (total, state))) in entries.into_iter().enumerate() {
                let sent = s
                    .agent_uploads
                    .as_ref()
                    .map(|m| m.get(&name).copied().unwrap_or_default());
                let message = if sent.is_none() {
                    "Upload status unavailable".to_owned()
                } else {
                    if matches!(state, "Off" | "History only") {
                        match sent.unwrap_or_default() {
                            0 => "No past uploads".to_owned(),
                            1 => "1 past upload".to_owned(),
                            n => format!("{n} past uploads"),
                        }
                    } else {
                        progress(total, sent, "file")
                    }
                };
                list = list.child(
                    row(index == 0)
                        .child(mark(&name, 23.0))
                        .child(view().flex_1().child(text(name).text_size(px(BASE))))
                        .child(
                            text(state)
                                .text_size(px(SMALL))
                                .text_color(if state == "On" { l.ok } else { l.text_2 }),
                        )
                        .child(
                            view()
                                .w(px(150.0))
                                .items_end()
                                .child(text(message).text_size(px(SMALL))),
                        ),
                );
            }
            list.into_element()
        }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn distinguishes_saved_from_uploaded() {
        assert_eq!(progress(3, None, "chat"), "3 chats saved");
        assert_eq!(progress(3, Some(2), "chat"), "2 of 3 chats uploaded");
        assert_eq!(progress(1, Some(1), "file"), "1 file uploaded");
        assert_eq!(progress(0, Some(0), "file"), "No files yet");
    }
}
