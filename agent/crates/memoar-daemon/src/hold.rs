//! What may not be sent right now.
//!
//! The caller decides what is held: a pause in the desktop app holds
//! everything, a turned-off source or a paused or disconnected chat account
//! holds its own rows. The engine asks again right before every request it
//! makes, so a change takes effect at the next request boundary. A body already
//! on the wire is finished, never cut off.

use std::collections::HashSet;

use crate::error::DaemonError;
use crate::upload::Pacer;

/// Held rows stay queued as they are: no attempt is charged and nothing
/// declares them to the archive.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Hold {
    /// Nothing may be sent, not even a question to the archive.
    pub all: bool,
    /// Sources whose rows wait.
    pub sources: HashSet<String>,
}

impl Hold {
    #[must_use]
    pub fn everything() -> Self {
        Self {
            all: true,
            sources: HashSet::new(),
        }
    }

    #[must_use]
    pub fn sources<S: Into<String>>(sources: impl IntoIterator<Item = S>) -> Self {
        Self {
            all: false,
            sources: sources.into_iter().map(Into::into).collect(),
        }
    }

    #[must_use]
    pub fn blocks(&self, source: &str) -> bool {
        self.all || self.sources.contains(source)
    }
}

impl From<HashSet<String>> for Hold {
    fn from(sources: HashSet<String>) -> Self {
        Self {
            all: false,
            sources,
        }
    }
}

pub(crate) type HoldCheck = dyn Fn() -> Result<Hold, DaemonError> + Send + Sync;

/// How one engine paces and gates what it sends.
#[derive(Default)]
pub(crate) struct UploadPolicy {
    pub(crate) pacer: Option<Pacer>,
    pub(crate) hold: Option<Box<HoldCheck>>,
}

impl UploadPolicy {
    /// The hold as of now. Without a check nothing is held.
    pub(crate) fn hold(&self) -> Result<Hold, DaemonError> {
        self.hold
            .as_ref()
            .map_or_else(|| Ok(Hold::default()), |check| check())
    }
}
