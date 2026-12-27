//! One sync pass for one service: check the sign-in, list what changed,
//! fetch it, hand it to the queue.
//!
//! The pass is the same for every service. It knows nothing about a web view
//! or a disk: requests go through a [`Transport`] and conversations to a
//! [`Sink`], so the tests drive it with fakes and no network.

use std::collections::HashSet;

use super::file_pass::{self, Leftover};
use super::files::Download;
use super::pacing::{Budget, Clock, Jitter, Limits, Paced};
use super::service::{Service, ServiceInfo, Summary, SyncError, Transport};
use super::state::{Health, SyncState};

/// Where fetched conversations and files go. The queue in the app.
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

    /// Keeps one attachment file for upload under the service's file source.
    ///
    /// # Errors
    /// When it could not be kept, which stops the pass.
    fn store_file(&mut self, service: &ServiceInfo, file: &Download<'_>) -> Result<(), String>;

    /// A stored conversation's bytes, to list the attachments of
    /// conversations kept before files were fetched.
    fn stored(&mut self, _id: &str) -> Option<Vec<u8>> {
        None
    }

    /// Called after every change to `state`, so a pass cut short keeps its
    /// progress.
    fn checkpoint(&mut self, state: &SyncState);
}

/// What a pass did.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Outcome {
    pub fetched: u32,
    /// Attachment files kept.
    pub files: u32,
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
    let budget = limits.budget(now, state);
    let mut outcome = Outcome::default();
    if budget.count == 0 && state.fetched_today < limits.daily_cap {
        return outcome;
    }
    let mut paced = Paced::new(transport, clock, jitter, limits.slowed(state.slowdown));
    let result = pass(
        service,
        &mut paced,
        state,
        sink,
        limits,
        budget,
        &mut outcome,
    );
    // Files only after the conversations, from the credits they left.
    let result = match result {
        Ok(Some(left)) => file_pass::download(service, &mut paced, state, sink, left, clock.now())
            .map(|kept| outcome.files = kept),
        Ok(None) => Ok(()),
        Err(error) => Err(error),
    }
    .map(|()| state.fetched_today >= limits.daily_cap);
    outcome.requests = paced.sent;
    let now = clock.now();
    state.retry_at = None;
    state.health = match result {
        Ok(capped) => {
            state.strikes = 0;
            if outcome.fetched + outcome.files > 0 {
                state.slowdown = state.slowdown.saturating_sub(1);
            }
            state.last_sync_at = Some(now);
            if capped { Health::Capped } else { Health::Ok }
        }
        Err(SyncError::SignedOut) => Health::NeedsSignIn,
        Err(SyncError::Throttled { retry_after }) => throttle(state, now, limits, retry_after),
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

pub(super) fn throttle(
    state: &mut SyncState,
    now: chrono::DateTime<chrono::Utc>,
    limits: Limits,
    retry_after: Option<std::time::Duration>,
) -> Health {
    state.strikes = state.strikes.saturating_add(1);
    state.slowdown = state.slowdown.saturating_add(1).min(2);
    let wait = limits.wait_after(state.strikes, retry_after);
    Health::Throttled {
        until: chrono::Duration::from_std(wait)
            .ok()
            .and_then(|delay| now.checked_add_signed(delay))
            .unwrap_or(chrono::DateTime::<chrono::Utc>::MAX_UTC),
    }
}
/// The conversations of a pass. `None` when the daily allowance was spent
/// before it began, else the credits left over for files.
fn pass(
    service: &dyn Service,
    transport: &mut dyn Transport,
    state: &mut SyncState,
    sink: &mut dyn Sink,
    limits: Limits,
    mut budget: Budget,
    outcome: &mut Outcome,
) -> Result<Option<Leftover>, SyncError> {
    if state.fetched_today >= limits.daily_cap {
        return Ok(None);
    }
    let account = service.account(transport)?;
    let count = budget.count as usize;
    let (changed, complete) = changes(service, transport, state, &account, limits, count)?;
    // Each fetch checkpoints a new stamp. Until all changes are stored, a
    // matching stamp on page one says nothing about the remaining pages.
    state.backfilled = false;
    let complete = complete && changed.len() <= count;
    let mut skipped = 0;
    for summary in changed.into_iter().take(count) {
        // Charge attempts, including throttled or unreadable conversations.
        budget.slot += budget.period;
        budget.count -= 1;
        state.next_slot = Some(budget.slot);
        let bytes = match service.fetch(transport, &account, &summary) {
            Ok(bytes) => bytes,
            // One conversation the code cannot read does not stop the rest.
            // Defer this exact stamp behind untried conversations.
            Err(error) if error.skips_one() => {
                skipped += 1;
                state.deferred.insert(summary.id, summary.updated);
                continue;
            }
            Err(error) => return Err(error),
        };
        sink.store(service.info(), &summary, &bytes)
            .map_err(SyncError::Store)?;
        file_pass::register(service, state, &summary.id, &bytes);
        state.deferred.remove(&summary.id);
        state.known.insert(summary.id, summary.updated);
        state.fetched_today += 1;
        outcome.fetched += 1;
        sink.checkpoint(state);
    }
    state.skipped = skipped;
    state.backfilled = complete && skipped == 0;
    if state.backfilled {
        state.inventory = None;
    }
    Ok(Some(Leftover { account, budget }))
}

/// The listed conversations whose stamp differs from the kept one, newest
/// first, and whether the list was read to its end.
fn changes(
    service: &dyn Service,
    transport: &mut dyn Transport,
    state: &mut SyncState,
    account: &super::service::Account,
    limits: Limits,
    budget: usize,
) -> Result<(Vec<Summary>, bool), SyncError> {
    if service.inventory_first() && !state.backfilled {
        return super::inventory::changes(service, transport, state, account, limits);
    }
    let mut seen = HashSet::new();
    let mut changed = Vec::new();
    let mut deferred = Vec::new();
    let mut cursor: Option<String> = None;
    let resume = state.resume.take();
    let mut head = None;
    let mut jumped = false;
    for _ in 0..limits.page_cap {
        let page = service.list(transport, account, cursor.as_deref())?;
        if cursor.is_none() {
            head = page.items.first().map(|item| item.id.clone());
        }
        let first_change = if changed.is_empty() {
            cursor.as_deref().and_then(|at| at.parse().ok())
        } else {
            None
        };
        let mut new_here = 0;
        let mut reached_known = false;
        for item in page.items {
            if !seen.insert(item.id.clone()) {
                continue;
            }
            new_here += 1;
            if state.known.get(&item.id) == Some(&item.updated) {
                reached_known = true;
            } else if state.deferred.get(&item.id) == Some(&item.updated) {
                deferred.push(item);
            } else {
                changed.push(item);
            }
        }
        if state.resume.is_none() && !changed.is_empty() {
            state.resume = head.clone().zip(first_change);
        }

        // The list runs newest change first: past the first conversation
        // that has not changed, none has. Only after the first full backfill,
        // which this shortcut would otherwise cut short.
        if state.backfilled && reached_known {
            return Ok((changed, true));
        }
        // A provider ignoring the cursor can repeat a page forever.
        if new_here == 0 && page.next.is_some() {
            return Ok((changed, false));
        }
        let Some(next) = page.next else {
            // Confirm skipped pages once before declaring the history complete.
            if changed.len() <= budget {
                state.resume = None;
            }
            if !jumped {
                state.deferred.clear();
                changed.extend(deferred);
            }
            return Ok((changed, !jumped));
        };
        if changed.len() >= budget {
            return Ok((changed, false));
        }
        // Only resume a stable, known prefix. A new head invalidates the offset.
        if cursor.is_none()
            && changed.is_empty()
            && let Some((id, offset)) = &resume
            && head.as_ref() == Some(id)
            && next.parse::<usize>().is_ok_and(|at| *offset > at)
        {
            cursor = Some(offset.to_string());
            jumped = true;
        } else {
            cursor = Some(next);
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
