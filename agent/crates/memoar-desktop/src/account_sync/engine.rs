//! One sync pass for one service: check the sign-in, list what changed,
//! fetch it, hand it to the queue.
//!
//! The pass is the same for every service. It knows nothing about a web view
//! or a disk: requests go through a [`Transport`] and conversations to a
//! [`Sink`], so the tests drive it with fakes and no network.

use std::collections::HashSet;

use super::pacing::{Clock, Jitter, Limits, Paced};
use super::service::{Service, ServiceInfo, Summary, SyncError, Transport};
use super::state::{Health, SyncState};

/// Where fetched conversations go. The queue in the app.
pub trait Sink {
    /// Keeps one conversation's bytes for upload.
    ///
    /// # Errors
    /// When it could not be kept, which stops the pass.
    fn store(
        &mut self,
        service: &ServiceInfo,
        summary: &Summary,
        bytes: &[u8],
    ) -> Result<(), String>;

    /// Called after every change to `state`, so a pass cut short keeps its
    /// progress.
    fn checkpoint(&mut self, state: &SyncState);
}

/// What a pass did.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Outcome {
    pub fetched: u32,
    pub requests: u32,
}

/// Runs one pass, whatever the state says, and leaves the result in `state`.
pub fn run(
    service: &dyn Service,
    transport: &mut dyn Transport,
    state: &mut SyncState,
    sink: &mut dyn Sink,
    clock: &dyn Clock,
    limits: Limits,
    jitter: &mut Jitter,
) -> Outcome {
    let now = clock.now();
    if state.day != Some(now.date_naive()) {
        state.day = Some(now.date_naive());
        state.fetched_today = 0;
    }
    let mut paced = Paced::new(transport, clock, jitter, limits);
    let mut outcome = Outcome::default();
    let result = pass(service, &mut paced, state, sink, limits, &mut outcome);
    outcome.requests = paced.sent;
    let now = clock.now();
    state.retry_at = None;
    state.health = match result {
        Ok(false) => {
            state.strikes = 0;
            state.last_sync_at = Some(now);
            Health::Ok
        }
        Ok(true) => {
            state.strikes = 0;
            state.last_sync_at = Some(now);
            Health::Capped
        }
        Err(SyncError::SignedOut) => Health::NeedsSignIn,
        Err(SyncError::Throttled { retry_after }) => {
            state.strikes += 1;
            let wait = limits.wait_after(state.strikes, retry_after);
            Health::Throttled {
                until: chrono::Duration::from_std(wait)
                    .ok()
                    .and_then(|delay| now.checked_add_signed(delay))
                    .unwrap_or(chrono::DateTime::<chrono::Utc>::MAX_UTC),
            }
        }
        Err(error) => {
            state.retry_at = Some(now + chrono::Duration::minutes(5));
            Health::Failed {
                message: describe(&error),
            }
        }
    };
    sink.checkpoint(state);
    outcome
}

/// The pass itself. `Ok(true)` when it stopped at the daily allowance.
fn pass(
    service: &dyn Service,
    transport: &mut dyn Transport,
    state: &mut SyncState,
    sink: &mut dyn Sink,
    limits: Limits,
    outcome: &mut Outcome,
) -> Result<bool, SyncError> {
    if state.fetched_today >= limits.daily_cap {
        return Ok(true);
    }
    let account = service.account(transport)?;
    let (changed, complete) = changes(service, transport, state, &account, limits)?;
    // Each fetch checkpoints a new stamp. Until all changes are stored, a
    // matching stamp on page one says nothing about the remaining pages.
    state.backfilled = false;
    let mut capped = false;
    let mut skipped = 0;
    for summary in changed {
        if state.fetched_today >= limits.daily_cap {
            capped = true;
            break;
        }
        let bytes = match service.fetch(transport, &account, &summary) {
            Ok(bytes) => bytes,
            // One conversation the code cannot read does not stop the rest.
            // It is not marked as fetched, so the next pass tries it again.
            Err(error) if error.skips_one() => {
                skipped += 1;
                continue;
            }
            Err(error) => return Err(error),
        };
        sink.store(service.info(), &summary, &bytes)
            .map_err(SyncError::Store)?;
        state.known.insert(summary.id, summary.updated);
        state.fetched_today += 1;
        outcome.fetched += 1;
        sink.checkpoint(state);
    }
    state.skipped = skipped;
    state.backfilled = complete && !capped && skipped == 0;
    Ok(capped)
}

/// The listed conversations whose stamp differs from the kept one, newest
/// first, and whether the list was read to its end.
fn changes(
    service: &dyn Service,
    transport: &mut dyn Transport,
    state: &SyncState,
    account: &super::service::Account,
    limits: Limits,
) -> Result<(Vec<Summary>, bool), SyncError> {
    let mut seen = HashSet::new();
    let mut changed = Vec::new();
    let mut cursor: Option<String> = None;
    for _ in 0..limits.page_cap {
        let page = service.list(transport, account, cursor.as_deref())?;
        let mut new_here = 0;
        let mut reached_known = false;
        for item in page.items {
            if !seen.insert(item.id.clone()) {
                continue;
            }
            new_here += 1;
            if state.known.get(&item.id) == Some(&item.updated) {
                reached_known = true;
            } else {
                changed.push(item);
            }
        }
        // A page with nothing not seen before means the service ignored the
        // cursor and sent the same page again. Reading on would never end.
        if new_here == 0 {
            return Ok((changed, true));
        }
        // The list runs newest change first: past the first conversation
        // that has not changed, none has. Only after the first full backfill,
        // which this shortcut would otherwise cut short.
        if state.backfilled && reached_known {
            return Ok((changed, true));
        }
        match page.next {
            Some(next) => cursor = Some(next),
            None => return Ok((changed, true)),
        }
    }
    Ok((changed, false))
}

/// A sentence for the status line. Never the response body: it is the
/// person's data.
#[must_use]
pub fn describe(error: &SyncError) -> String {
    match error {
        SyncError::SignedOut => "Signed out".to_owned(),
        SyncError::Throttled { .. } => "The service asked to slow down".to_owned(),
        SyncError::Unavailable(why) => format!("Could not reach the service: {why}"),
        SyncError::Shape(what) => {
            format!("The service changed how it answers ({what}). Update memoar")
        }
        SyncError::Http(status) => format!("The service answered HTTP {status}"),
        SyncError::Store(why) => format!("Could not keep a conversation: {why}"),
    }
}

#[cfg(test)]
#[path = "engine_tests.rs"]
mod tests;
