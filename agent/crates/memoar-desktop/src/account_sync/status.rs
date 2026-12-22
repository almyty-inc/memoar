//! One line per service, for the tray and the Chat accounts page:
//! "ChatGPT · synced 5 minutes ago · 1,204 chats", "Claude · needs sign-in".

use chrono::{DateTime, Utc};

use super::state::{Health, SyncState};
use crate::schedule::ago;

/// What a service is doing, in a few words.
#[must_use]
pub fn phrase(state: &SyncState, now: DateTime<Utc>) -> String {
    if !state.connected {
        return "not connected".to_owned();
    }
    if state.paused {
        return "paused".to_owned();
    }
    match &state.health {
        Health::NeedsSignIn => "needs sign-in".to_owned(),
        Health::Throttled { until } if *until > now => {
            format!(
                "Rate limited · retry after {}",
                until.with_timezone(&chrono::Local).format("%H:%M")
            )
        }
        Health::Capped => "daily limit reached, continues tomorrow".to_owned(),
        Health::Failed { .. } => match state.retry_at {
            Some(at) if at > now => format!(
                "Sync interrupted · retry at {}",
                at.with_timezone(&chrono::Local).format("%H:%M")
            ),
            _ => "sync failed, retrying later".to_owned(),
        },
        Health::Ok | Health::Throttled { .. } => match state.last_sync_at {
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

fn grouped(n: usize) -> String {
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
        assert_eq!(
            phrase(&state, now()),
            "daily limit reached, continues tomorrow"
        );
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
}
