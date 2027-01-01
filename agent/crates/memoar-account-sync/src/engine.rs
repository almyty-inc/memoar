//! One sync pass for one service: check the sign-in, list what changed,
//! fetch it, hand it to the host's queue.
//!
//! The pass is the same for every service and every host. It awaits its
//! requests and its writes through [`Io`], so it knows nothing about a web view
//! or a disk, and [`crate::machine::Machine`] turns it into steps. [`run`]
//! drives those steps for a blocking host with a [`Transport`], a [`Sink`] and
//! a [`Clock`].

use crate::file_pass::{self, Leftover};
use crate::files::Download;
use crate::machine::{Action, Io, Machine, Reply};
use crate::pacing::{Budget, Clock, Jitter, Limits};
use crate::service::{Service, ServiceInfo, Summary, SyncError, Transport};
use crate::state::{Health, SyncState};

/// Where a blocking host keeps fetched conversations and files.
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
#[derive(Debug, Clone, PartialEq, Eq, Default, serde::Serialize)]
pub struct Outcome {
    pub fetched: u32,
    /// Attachment files kept.
    pub files: u32,
    pub requests: u32,
}

/// Runs one pass, whatever the state says, and leaves the result in `state`:
/// the step machine driven by a blocking host.
pub fn run(
    service: &dyn Service,
    transport: &mut dyn Transport,
    state: &mut SyncState,
    sink: &mut dyn Sink,
    clock: &dyn Clock,
    limits: Limits,
    jitter: &mut Jitter,
) -> Outcome {
    let mut machine = Machine::new(
        service,
        std::mem::take(state),
        limits,
        jitter.clone(),
        clock.now(),
    );
    loop {
        let reply = match machine.next(clock.now()) {
            Action::Done => break,
            Action::Wait(pause) => {
                clock.sleep(pause);
                continue;
            }
            Action::Fetch(request) => Reply::Response(transport.send(&request)),
            Action::Store { summary, bytes } => {
                Reply::Kept(sink.store(service.info(), &summary, &bytes))
            }
            Action::StoreFile {
                file,
                bytes,
                content_type,
            } => Reply::Kept(sink.store_file(
                service.info(),
                &Download {
                    file: &file,
                    bytes: &bytes,
                    content_type: content_type.as_deref(),
                },
            )),
            Action::Stored { id } => Reply::Stored(sink.stored(&id)),
            Action::Checkpoint(kept) => {
                sink.checkpoint(&kept);
                Reply::Saved
            }
        };
        machine.feed(reply);
    }
    let Some(finished) = machine.finish() else {
        return Outcome::default();
    };
    *state = finished.state;
    *jitter = finished.jitter;
    finished.outcome
}

/// The pass itself, awaiting every request and write through `io`.
pub(crate) async fn pass_over(
    service: &dyn Service,
    io: &Io,
    mut state: SyncState,
    limits: Limits,
) -> (SyncState, Outcome) {
    let now = io.now();
    if state.day != Some(now.date_naive()) {
        state.day = Some(now.date_naive());
        state.fetched_today = 0;
    }
    let budget = limits.budget(now, &state);
    let mut outcome = Outcome::default();
    if budget.count == 0 && state.fetched_today < limits.daily_cap {
        return (state, outcome);
    }
    let result = pass(service, io, &mut state, limits, budget, &mut outcome).await;
    // Files only after the conversations, from the credits they left.
    let result = match result {
        Ok(Some(left)) => file_pass::download(service, io, &mut state, left, io.now())
            .await
            .map(|kept| outcome.files = kept),
        Ok(None) => Ok(()),
        Err(error) => Err(error),
    }
    .map(|()| state.fetched_today >= limits.daily_cap);
    outcome.requests = io.sent();
    let now = io.now();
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
        Err(SyncError::Throttled { retry_after }) => throttle(&mut state, now, limits, retry_after),
        Err(error) => {
            state.retry_at = Some(now + chrono::Duration::minutes(5));
            Health::Failed {
                message: describe(&error),
            }
        }
    };
    io.checkpoint(&state).await;
    (state, outcome)
}

/// The health after a throttle, counting it and slowing the next passes.
pub fn throttle(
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
async fn pass(
    service: &dyn Service,
    io: &Io,
    state: &mut SyncState,
    limits: Limits,
    mut budget: Budget,
    outcome: &mut Outcome,
) -> Result<Option<Leftover>, SyncError> {
    if state.fetched_today >= limits.daily_cap {
        return Ok(None);
    }
    let account = io.call(|transport| service.account(transport)).await?;
    let count = budget.count as usize;
    let (changed, complete) = changes(service, io, state, &account, limits, count).await?;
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
        let bytes = match io
            .call(|transport| service.fetch(transport, &account, &summary))
            .await
        {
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
        io.store(&summary, &bytes).await.map_err(SyncError::Store)?;
        file_pass::register(service, state, &summary.id, &bytes);
        state.deferred.remove(&summary.id);
        state.known.insert(summary.id, summary.updated);
        state.fetched_today += 1;
        outcome.fetched += 1;
        io.checkpoint(state).await;
    }
    state.skipped = skipped;
    state.backfilled = complete && skipped == 0;
    if state.backfilled {
        state.inventory = None;
    }
    Ok(Some(Leftover { account, budget }))
}

#[path = "engine_changes.rs"]
mod listing;
use listing::changes;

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
