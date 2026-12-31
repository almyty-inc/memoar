//! One line per service, for the tray and the Chat accounts page:
//! "ChatGPT · synced 5 minutes ago · 1,204 chats", "Claude · needs sign-in".

use chrono::{DateTime, Utc};

use super::state::{Health, SyncState};
use crate::schedule::ago;

fn local_time(at: DateTime<Utc>, now: DateTime<Utc>) -> String {
    let local = at.with_timezone(&chrono::Local);
    let same_day = local.date_naive() == now.with_timezone(&chrono::Local).date_naive();
    local
        .format(if same_day { "%H:%M" } else { "%b %-d at %H:%M" })
        .to_string()
}
/// What a service is doing, in a few words.
#[must_use]
pub fn phrase(state: &SyncState, now: DateTime<Utc>) -> String {
    if let Health::Throttled { until } = state.health
        && until > now
        && !state.paused
    {
        return format!("Rate limited · retry after {}", local_time(until, now));
    }
    if !state.connected {
        return "not connected".to_owned();
    }
    if state.paused {
        return "paused".to_owned();
    }
    match &state.health {
        Health::NeedsSignIn => "needs sign-in".to_owned(),
        Health::Capped => state
            .day
            .and_then(|day| day.succ_opt()?.and_hms_opt(0, 0, 0))
            .map(|midnight| {
                midnight
                    .and_utc()
                    .max(state.next_slot.unwrap_or(midnight.and_utc()))
            })
            .filter(|at| *at > now)
            .map_or_else(
                || "Sync due".to_owned(),
                |at| format!("Memoar daily limit · resumes {}", local_time(at, now)),
            ),
        Health::Failed { .. } => match state.retry_at {
            Some(at) if at > now => format!("Sync interrupted · retry at {}", local_time(at, now)),
            _ => "sync failed, retrying later".to_owned(),
        },
        Health::Ok | Health::Throttled { .. } => match state.last_sync_at {
            Some(at) if !state.backfilled => {
                let next = (at + state.interval()).max(state.next_slot.unwrap_or(at));
                if next > now {
                    if let Some(inv) = &state.inventory {
                        let remaining = inv
                            .items
                            .iter()
                            .filter(|item| state.known.get(&item.id) != Some(&item.updated))
                            .count();
                        format!(
                            "{remaining} remaining · next check {}",
                            local_time(next, now)
                        )
                    } else {
                        format!("Importing history · next check {}", local_time(next, now))
                    }
                } else {
                    "Import due".to_owned()
                }
            }
            Some(_) if state.next_slot.is_some_and(|at| at > now) => {
                format!(
                    "Next sync available at {}",
                    local_time(state.next_slot.unwrap_or(now), now)
                )
            }
            Some(at) => format!("synced {}", ago(&at.to_rfc3339(), now)),
            None if state.known.is_empty() => "Starting import…".to_owned(),
            None => "Import will resume automatically".to_owned(),
        },
    }
}

/// `1,204 chats`, or nothing before the first conversation.
#[must_use]
pub fn chats(count: usize) -> Option<String> {
    match count {
        0 => None,
        1 => Some("1 chat".to_owned()),
        n => Some(format!("{} chats", grouped(n))),
    }
}

/// A local download is distinct from an acknowledgement in the upload queue.
#[must_use]
pub fn files(state: &SyncState, uploaded: Option<usize>) -> Option<String> {
    let c = state.file_counts();
    if c.known == 0 {
        return None;
    }
    let total = grouped(c.known);
    let mut parts = match uploaded {
        Some(n) => vec![format!(
            "Files · {} of {total} uploaded",
            grouped(n.min(c.fetched))
        )],
        None => vec![format!(
            "Files · {} of {total} saved locally",
            grouped(c.fetched)
        )],
    };
    if let Some(extra) = file_exceptions(c, uploaded) {
        parts.push(extra);
    }
    Some(parts.join(" · "))
}

pub(crate) fn file_exceptions(
    c: super::files::FileCounts,
    uploaded: Option<usize>,
) -> Option<String> {
    let mut parts = Vec::new();
    for (count, label) in [
        (
            c.fetched.saturating_sub(uploaded.unwrap_or(c.fetched)),
            "local only",
        ),
        (c.pending, "pending"),
        (c.retrying, "to retry"),
        (c.failed - c.retrying, "skipped"),
    ] {
        if count > 0 {
            parts.push(format!("{} {label}", grouped(count)));
        }
    }
    (!parts.is_empty()).then(|| parts.join(" · "))
}

/// Display only known reason categories, never provider response text.
pub(crate) fn file_details(state: &SyncState, now: DateTime<Utc>) -> Option<String> {
    use super::files::FileStatus;
    let mut skipped = std::collections::BTreeMap::new();
    let mut retry: Option<DateTime<Utc>> = None;
    for entry in state.files.values() {
        match &entry.status {
            FileStatus::Failed { retry_at, .. } => {
                retry = Some(retry.map_or(*retry_at, |at| at.min(*retry_at)))
            }
            FileStatus::NotFetched { reason } => {
                let why = if reason.starts_with("larger than ") {
                    "over the size limit"
                } else if reason.starts_with("failed ") {
                    "retry limit reached"
                } else if reason.contains("file host") {
                    "blocked by the file host"
                } else if reason.contains("does not follow") {
                    "unsupported download link"
                } else if reason.contains("no longer") {
                    "no longer available"
                } else {
                    "no download available"
                };
                *skipped.entry(why).or_insert(0_usize) += 1;
            }
            _ => {}
        }
    }
    let mut notes = Vec::new();
    if !state.paused
        && state.backfilled
        && state.health == Health::Ok
        && state
            .files
            .values()
            .any(|entry| entry.status == FileStatus::Pending)
        && let Some(last) = state.last_sync_at
    {
        let at = (last + state.interval()).max(state.next_slot.unwrap_or(last));
        if at > now {
            notes.push(format!("Next file check {}", local_time(at, now)));
        }
    }
    if let Some(at) = retry {
        let at = at.max(state.next_slot.unwrap_or(at));
        notes.push(if at > now {
            format!("File retries eligible after {}", local_time(at, now))
        } else {
            "Files will retry on the next eligible sync".to_owned()
        });
    }
    if !skipped.is_empty() {
        let reasons = skipped
            .into_iter()
            .map(|(why, n)| format!("{} {why}", grouped(n)))
            .collect::<Vec<_>>()
            .join(", ");
        notes.push(format!(
            "Skipped · {reasons}. Check the originals with the provider."
        ));
    }
    (!notes.is_empty()).then(|| notes.join("\n"))
}
pub(crate) fn grouped(n: usize) -> String {
    let digits = n.to_string();
    let mut out = String::new();
    for (index, digit) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index).is_multiple_of(3) {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

/// The whole line.
#[must_use]
pub fn line(name: &str, state: &SyncState, now: DateTime<Utc>) -> String {
    let mut parts = vec![name.to_owned(), phrase(state, now)];
    if state.connected
        && let Some(count) = chats(state.known.len())
    {
        parts.push(count);
    }
    parts.join(" · ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn now() -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 12, 7, 12, 0, 0).unwrap()
    }

    fn synced(count: usize) -> SyncState {
        let mut state = SyncState {
            connected: true,
            backfilled: true,
            last_sync_at: Some(now() - chrono::Duration::minutes(5)),
            ..SyncState::default()
        };
        for n in 0..count {
            state.known.insert(format!("c{n}"), "1".to_owned());
        }
        state
    }

    #[test]
    fn a_synced_service_says_when_and_how_many() {
        assert_eq!(
            line("ChatGPT", &synced(1204), now()),
            "ChatGPT · synced 5 minutes ago · 1,204 chats"
        );
        assert_eq!(
            line("ChatGPT", &synced(1), now()),
            "ChatGPT · synced 5 minutes ago · 1 chat"
        );
    }

    #[test]
    fn every_state_has_its_words() {
        let mut state = synced(0);
        state.health = Health::NeedsSignIn;
        assert_eq!(line("Claude", &state, now()), "Claude · needs sign-in");
        state.health = Health::Throttled {
            until: now() + chrono::Duration::minutes(3),
        };
        assert!(phrase(&state, now()).starts_with("Rate limited · retry after "));
        state.health = Health::Capped;
        state.day = Some(now().date_naive());
        assert!(phrase(&state, now()).starts_with("Memoar daily limit · resumes "));
        state.health = Health::Ok;
        state.backfilled = false;
        assert!(phrase(&state, now()).starts_with("Importing history · next check "));
        state.health = Health::Failed {
            message: "x".to_owned(),
        };
        assert_eq!(phrase(&state, now()), "sync failed, retrying later");
        state.paused = true;
        assert_eq!(phrase(&state, now()), "paused");
        assert_eq!(
            line("Claude", &SyncState::default(), now()),
            "Claude · not connected"
        );
        assert_eq!(
            phrase(
                &SyncState {
                    connected: true,
                    ..SyncState::default()
                },
                now()
            ),
            "Starting import…"
        );
    }

    #[test]
    fn an_interrupted_first_import_keeps_progress_visible() {
        let mut state = synced(12);
        state.last_sync_at = None;
        state.health = Health::Throttled { until: now() };
        assert_eq!(phrase(&state, now()), "Import will resume automatically");
    }

    #[test]
    fn thousands_are_grouped() {
        assert_eq!(grouped(7), "7");
        assert_eq!(grouped(1204), "1,204");
        assert_eq!(grouped(1_234_567), "1,234,567");
    }

    #[test]
    fn local_files_need_upload_confirmation() {
        use crate::account_sync::files::{FileEntry, FileRef, FileStatus};
        let mut state = synced(1);
        assert_eq!(files(&state, None), None);
        for (id, status) in [
            ("a", FileStatus::Fetched),
            ("b", FileStatus::Pending),
            (
                "c",
                FileStatus::NotFetched {
                    reason: "gone".to_owned(),
                },
            ),
        ] {
            let file = FileRef {
                id: id.to_owned(),
                conversation: "c0".to_owned(),
                name: None,
                media_type: None,
                size: None,
                path: None,
            };
            state
                .files
                .insert(id.to_owned(), FileEntry { file, status });
        }
        assert_eq!(
            files(&state, None).as_deref(),
            Some("Files · 1 of 3 saved locally · 1 pending · 1 skipped")
        );
        assert_eq!(
            files(&state, Some(0)).as_deref(),
            Some("Files · 0 of 3 uploaded · 1 local only · 1 pending · 1 skipped")
        );
        assert!(
            file_details(&state, Utc::now())
                .unwrap()
                .contains("no download available")
        );
        state.files.remove("c");
        assert_eq!(
            files(&state, Some(1)).as_deref(),
            Some("Files · 1 of 2 uploaded · 1 pending")
        );
        assert_eq!(
            files(&state, None).as_deref(),
            Some("Files · 1 of 2 saved locally · 1 pending")
        );
    }
}
