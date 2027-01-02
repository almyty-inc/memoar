//! Inventory a service once during backfill. Revalidate the head on every
//! pass and invalidate the snapshot when an account or listing changes.
use super::{
    machine::Io,
    pacing::Limits,
    service::{Account, Service, Summary, SyncError},
    state::SyncState,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Inventory {
    scope: String,
    pub items: Vec<Summary>,
}

pub(crate) async fn changes(
    service: &dyn Service,
    io: &Io,
    state: &mut SyncState,
    account: &Account,
    limits: Limits,
) -> Result<(Vec<Summary>, bool), SyncError> {
    let mut items = Vec::new();
    let mut seen = HashSet::new();
    let mut cursor = None;
    let mut complete = false;
    for _ in 0..limits.page_cap {
        let page = io
            .call(|transport| service.list(transport, account, cursor.as_deref()))
            .await?;
        if cursor.is_none()
            && let Some(cache) = &state.inventory
            && cache.scope == account.scope
            && cache.items.starts_with(&page.items)
            && (page.next.is_some() || cache.items.len() == page.items.len())
        {
            items = cache.items.clone();
            complete = true;
            break;
        }
        state.inventory = None;
        let before = items.len();
        items.extend(page.items.into_iter().filter(|i| seen.insert(i.id.clone())));
        let Some(next) = page.next else {
            complete = true;
            break;
        };
        if items.len() == before {
            break;
        }
        cursor = Some(next);
    }
    // Repeated or capped listings are never cached as complete.
    if complete {
        state.resume = None;
        state.inventory = Some(Inventory {
            scope: account.scope.clone(),
            items: items.clone(),
        });
    }
    let (mut changed, mut deferred): (Vec<_>, Vec<_>) = items
        .into_iter()
        .filter(|i| state.known.get(&i.id) != Some(&i.updated))
        .partition(|i| state.deferred.get(&i.id) != Some(&i.updated));
    // One place for the oldest missing chat. Remaining places follow recent activity.
    if let Some((index, _)) = changed
        .iter()
        .enumerate()
        .min_by_key(|(_, s)| s.created.as_ref().unwrap_or(&s.updated))
    {
        changed[..=index].rotate_right(1);
    }
    if complete {
        state.deferred.clear();
        changed.append(&mut deferred);
    }
    Ok((changed, complete))
}
