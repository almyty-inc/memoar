//! Provider progress counts distinct files or chats on this computer.
use nsh_core::ui::FontWeight;
use nsh_core::ui::prelude::*;

use super::controls::button;
use super::look::look;
use super::style::{BASE, SMALL, group, row};
use crate::account_sync::control::{Activity, ServiceView};
use crate::account_sync::state::Health;
use crate::account_sync::status;
use crate::controller::Controller;
use crate::setup_ctl::Route;

fn heading(
    ctl: Controller,
    name: &'static str,
    id: &'static str,
    route: Route,
) -> impl IntoElement {
    let action = if route == Route::AddAccount {
        "Add account…"
    } else {
        "Choose sources…"
    };
    view()
        .flex_row()
        .items_center()
        .child(
            view().flex_1().child(
                text(name)
                    .font_family(super::brand::SANS)
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_size(px(13.0)),
            ),
        )
        .child(
            view()
                .test_id(id)
                .role(|| AccessibilityRole::Button)
                .label(move || action.to_owned())
                .py(px(6.0))
                .px(px(6.0))
                .rounded(px(7.0))
                .focus(super::controls::focused)
                .hover(|style| style.bg(look().inset))
                .on_press(move || ctl.open(route))
                .child(text(action).text_size(px(BASE)).text_color(look().link)),
        )
}

fn progress(total: u64, sent: Option<u64>, unit: &str) -> String {
    let noun = if total == 1 {
        unit.to_owned()
    } else {
        format!("{unit}s")
    };
    let total_text = status::grouped(total as usize);
    match sent {
        None => format!("{total_text} {noun} saved"),
        Some(n) if n < total => format!(
            "{} of {total_text} {noun} uploaded",
            status::grouped(n as usize)
        ),
        Some(_) if total == 0 => format!("No {noun} yet"),
        _ => format!("{total_text} {noun} uploaded"),
    }
}

/// Counts are the accessible label. The bar only represents confirmed uploads.
fn metric(label: String, uploaded: Option<usize>, total: usize) -> View {
    let l = look();
    let mut column = view().flex_1().gap(px(5.0)).child(
        text(label)
            .text_size(px(BASE))
            .tabular_nums()
            .text_color(l.text_2),
    );
    if let Some(n) = uploaded
        && n < total
        && total > 0
    {
        let fraction = n.min(total) as f32 / total as f32;
        let fill = l.primary;
        column = column.child(
            view().h(px(4.0)).rounded(px(2.0)).bg(l.rule).child(
                view()
                    .h(px(4.0))
                    .rounded(px(2.0))
                    .w(relative(fraction))
                    .bg(fill),
            ),
        );
    }
    column
}

/// Both screens read the same provider totals and show the same upload state.
pub(super) fn account_summary(service: &ServiceView, line: String) -> View {
    let l = look();
    let state = &service.state;
    let attention = matches!(
        state.health,
        Health::Failed { .. } | Health::NeedsSignIn | Health::Throttled { .. } | Health::Capped
    );
    let show_status = state.connected
        || service.activity != Activity::Idle
        || matches!(state.health,Health::Throttled{until} if until>chrono::Utc::now());
    let name = view()
        .flex_row()
        .items_center()
        .gap(px(9.0))
        .child(
            text(service.name)
                .text_size(px(14.0))
                .font_weight(FontWeight::SEMIBOLD),
        )
        .child(view().flex_1().items_end().children(show_status.then(|| {
            text(line)
                .text_size(px(SMALL))
                .text_color(if attention { l.warning } else { l.text_2 })
        })));
    let mut panel = view().gap(px(4.0)).child(name);
    let total = state.known.len();
    let counts = state.file_counts();
    if state.connected && (total > 0 || counts.known > 0) {
        let sent = service.uploaded.map(|n| n.min(total));
        let chats = progress(total as u64, sent.map(|n| n as u64), "chat");
        let mut metrics = view()
            .flex_row()
            .gap(px(20.0))
            .child(metric(chats, sent, total));
        if counts.known > 0 {
            let ack = service.uploaded_files.map(|n| n.min(counts.fetched));
            let files = if ack.is_none() {
                format!(
                    "{} of {} files saved locally",
                    status::grouped(counts.fetched),
                    status::grouped(counts.known)
                )
            } else {
                progress(counts.known as u64, ack.map(|n| n as u64), "file")
            };
            let mut column = metric(files, ack, counts.known);
            if let Some(extra) = status::file_exceptions(counts, service.uploaded_files) {
                column = column.child(
                    text(extra)
                        .text_size(px(SMALL))
                        .text_color(if counts.failed > 0 {
                            l.warning
                        } else {
                            l.text_2
                        })
                        .tabular_nums(),
                );
            }
            metrics = metrics.child(column);
        }
        panel = panel.child(metrics);
    }
    view().gap(px(4.0)).child(
        view()
            .flex_row()
            .gap(px(12.0))
            .items_center()
            .child(super::brand::provider_mark(service.name))
            .child(panel.flex_1()),
    )
}

pub(super) fn overview(ctl: Controller) -> impl IntoElement {
    let l = look();
    let show_inactive = signal(false);
    view()
        .child(heading(
            ctl,
            "Chat accounts",
            "manage-accounts",
            Route::AddAccount,
        ))
        .child(dynamic(move || {
            let now = ctl.now.get();
            let mut list = group();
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
                let id = service.id;
                let label = format!("{} · {line} · Show details", service.name);
                list = list.child(
                    row(first)
                        .test_id(&format!("overview-{id}"))
                        .role(|| AccessibilityRole::Button)
                        .label(move || label.clone())
                        .focus(super::controls::focused)
                        .hover(move |style| style.bg(l.inset))
                        .on_press(move || {
                            ctl.open(Route::AccountDetails(id));
                        })
                        .py(px(10.0))
                        .child(account_summary(&service, line).flex_1())
                        .child(text("›").text_size(px(18.0)).text_color(l.text_2)),
                );
                first = false;
            }
            if first {
                list = list.child(
                    text("Connect an account to sync your chats.")
                        .py(px(12.0))
                        .text_size(px(SMALL))
                        .text_color(l.text_2),
                );
            }
            list.into_element()
        }))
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
            let mut list = group();
            let mut entries: Vec<_> = entries.into_iter().collect();
            entries.sort_by_key(|(_, (_, state))| match *state {
                "On" | "Paused" => 0,
                "Off" => 1,
                _ => 2,
            });
            if entries.is_empty() {
                list = list.child(
                    text("No coding sessions found on this computer.")
                        .py(px(12.0))
                        .text_size(px(BASE))
                        .text_color(l.text_2),
                );
            }
            let active = entries
                .iter()
                .take_while(|(_, (_, state))| matches!(*state, "On" | "Paused"))
                .count();
            let inactive = entries.len() - active;
            let filter = (active > 0 && inactive > 0).then(|| {
                view().mt(px(6.0)).flex_row().child(button(
                    move || {
                        if show_inactive.get() {
                            "Hide inactive agents".into()
                        } else {
                            format!(
                                "Show {inactive} inactive agent{}",
                                if inactive == 1 { "" } else { "s" }
                            )
                        }
                    },
                    "toggle-inactive",
                    || false,
                    || true,
                    None,
                    move || show_inactive.set(!show_inactive.get()),
                ))
            });
            let section = view().mt(px(12.0)).child(heading(
                ctl,
                "Coding agents",
                "manage-sources",
                Route::Sources,
            ));
            if active > 0 && !show_inactive.get() {
                entries.truncate(active);
            }
            for (index, (name, (total, state))) in entries.into_iter().enumerate() {
                let sent = s
                    .agent_uploads
                    .as_ref()
                    .map(|m| m.get(&name).copied().unwrap_or_default());
                let message = match sent {
                    None => "Upload status unavailable".to_owned(),
                    Some(n) if matches!(state, "Off" | "History only") => match n {
                        0 => "No past uploads".to_owned(),
                        1 => "1 past upload".to_owned(),
                        n => format!("{n} past uploads"),
                    },
                    Some(_) => progress(total, sent, "session file"),
                };
                list = list.child(
                    row(index == 0)
                        .child(super::brand::provider_mark(&name))
                        .child(view().flex_1().child(text(name).text_size(px(BASE))))
                        .children(
                            (state != "On")
                                .then(|| text(state).text_size(px(SMALL)).text_color(l.text_2)),
                        )
                        .child(
                            view().max_w(px(220.0)).items_end().child(
                                text(message)
                                    .text_size(px(BASE))
                                    .text_color(l.text_2)
                                    .tabular_nums(),
                            ),
                        ),
                );
            }
            section.child(list).children(filter).into_element()
        }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn distinguishes_saved_from_uploaded() {
        assert_eq!(progress(3, None, "chat"), "3 chats saved");
        assert_eq!(progress(3, Some(2), "chat"), "2 of 3 chats uploaded");
        assert_eq!(
            progress(1, Some(1), "session file"),
            "1 session file uploaded"
        );
        assert_eq!(progress(0, Some(0), "file"), "No files yet");
        assert_eq!(
            progress(1819, Some(1050), "file"),
            "1,050 of 1,819 files uploaded"
        );
    }
}
