//! Which listed conversations changed since the last pass.

use std::collections::HashSet;

use crate::machine::Io;
use crate::pacing::Limits;
use crate::service::{Account, Service, Summary, SyncError};
use crate::state::SyncState;

/// The listed conversations whose stamp differs from the kept one, newest
/// first, and whether the list was read to its end.
pub(super) async fn changes(
    service: &dyn Service,
    io: &Io,
    state: &mut SyncState,
    account: &Account,
    limits: Limits,
    budget: usize,
) -> Result<(Vec<Summary>, bool), SyncError> {
    if service.inventory_first() && !state.backfilled {
        return crate::inventory::changes(service, io, state, account, limits).await;
    }
    let mut seen = HashSet::new();
    let mut changed = Vec::new();
    let mut deferred = Vec::new();
    let mut cursor: Option<String> = None;
    let resume = state.resume.take();
    let mut head = None;
    let mut jumped = false;
    for _ in 0..limits.page_cap {
        let page = io
            .call(|transport| service.list(transport, account, cursor.as_deref()))
            .await?;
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
