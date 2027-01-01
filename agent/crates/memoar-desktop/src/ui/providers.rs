//! Provider progress counts distinct files or chats on this computer.
use nsh_core::ui::FontWeight;
use nsh_core::ui::prelude::*;

use super::controls::{button, switch};
use super::look::look;
use super::style::{BASE, SMALL, action_group, action_row};
use crate::account_sync::control::{Activity, ServiceView};
use crate::account_sync::state::Health;
use crate::account_sync::status;
use crate::controller::Controller;
use crate::setup_ctl::Route;

fn heading(ctl: Controller) -> impl IntoElement {
    view()
        .flex_row()
        .items_center()
        .gap(px(8.0))
        .child(
            view().flex_1().child(
                text("Sources")
                    .font_family(super::brand::SANS)
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_size(px(14.0)),
            ),
        )
        .child(button(
            || "Manage…".into(),
            "manage-sources",
            || false,
            || true,
            None,
            move || ctl.open(Route::Sources),
        ))
        .child(button(
            || "Connect account…".into(),
            "manage-accounts",
            || false,
            || true,
            None,
            move || ctl.open(Route::AddAccount),
        ))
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
    view()
        .gap(px(8.0))
        .child(heading(ctl))
        .child(dynamic(move || source_list(ctl)))
}

fn source_list(ctl: Controller) -> impl IntoElement {
    let l = look();
    let now = ctl.now.get();
    let mut list = action_group();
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
        let total = state.known.len();
        let sent = service.uploaded.map(|n| n.min(total) as u64);
        let metric = progress(total as u64, sent, "chat");
        let current = matches!(state.health, Health::Ok)
            && !state.paused
            && state.backfilled
            && service.activity == Activity::Idle;
        let id = service.id;
        let label = format!("{} · {metric} · {line} · Show details", service.name);
        list = list.child(
            action_row(first)
                .test_id(&format!("overview-{id}"))
                .role(|| AccessibilityRole::Button)
                .label(move || label.clone())
                .focus(super::controls::focused)
                .hover(move |style| style.bg(l.inset))
                .on_press(move || {
                    ctl.open(Route::AccountDetails(id));
                })
                .child(super::brand::provider_mark(service.name))
                .child(
                    view()
                        .flex_1()
                        .child(text(service.name).text_size(px(BASE)))
                        .children(
                            (!current)
                                .then(|| text(line).text_size(px(SMALL)).text_color(l.text_2)),
                        ),
                )
                .children((total > 0).then(|| {
                    text(metric)
                        .text_size(px(BASE))
                        .text_color(l.text_2)
                        .tabular_nums()
                }))
                .child(
                    view()
                        .w(px(32.0))
                        .items_center()
                        .child(text("›").text_size(px(18.0)).text_color(l.text_2)),
                ),
        );
        first = false;
    }
    let s = ctl.status.get().unwrap_or_default();
    for source in s.stores.unwrap_or_default().into_iter().filter(|v| v.found) {
        let name = source.name;
        let on = source.on;
        let id = source.id;
        let total = s
            .agents
            .iter()
            .find(|a| a.name == name)
            .map_or(0, |a| a.sessions);
        let sent = s
            .agent_uploads
            .as_ref()
            .map(|m| m.get(&name).copied().unwrap_or_default());
        let message = if !on {
            "Sync off".to_owned()
        } else if total == 0 {
            "Detected".to_owned()
        } else {
            progress(total, sent, "session file")
        };
        list = list.child(
            action_row(first)
                .child(super::brand::provider_mark(&name))
                .child(
                    view()
                        .flex_1()
                        .child(text(name.clone()).text_size(px(BASE))),
                )
                .child(
                    view().max_w(px(220.0)).items_end().child(
                        text(message)
                            .text_size(px(BASE))
                            .text_color(l.text_2)
                            .tabular_nums(),
                    ),
                )
                .child(switch(
                    format!("Sync {name}"),
                    &format!("overview-source-{id}"),
                    move || on,
                    move || ctl.set_source(id.clone(), !on, name.clone()),
                )),
        );
        first = false;
    }
    if first {
        list = list.child(
            text("Coding agents appear automatically. Connect an account to import chats.")
                .px(px(13.0))
                .py(px(12.0))
                .text_size(px(BASE))
                .text_color(l.text_2),
        );
    }
    list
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
