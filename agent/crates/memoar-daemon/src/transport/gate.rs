//! The upload hold at the HTTP boundary.
//!
//! The sync engine asks the hold when it picks a batch and before each
//! upload, but a request can still be a long way from the wire after that: a
//! pacer slot, a token being minted, a `Retry-After` being waited out, a 409
//! that is followed by the whole file. So the transport asks again right
//! before every send, and a held request never leaves the machine.

use super::HttpTransport;
use crate::error::DaemonError;
use crate::hold::Hold;

impl HttpTransport {
    /// The same transport, asking `hold` right before every request it sends.
    ///
    /// A pause of everything holds every request. A held source holds the
    /// uploads of its rows and a manifest that names them.
    #[must_use]
    pub fn with_hold(
        mut self,
        hold: impl Fn() -> Result<Hold, DaemonError> + Send + Sync + 'static,
    ) -> Self {
        self.hold = Some(Box::new(hold));
        self
    }

    /// Nothing, or [`DaemonError::Held`] when the hold blocks everything or
    /// any of `sources`.
    ///
    /// A hold that cannot be read holds too. Sending is what cannot be taken
    /// back, and the engine reads the same hold before each upload, where a
    /// failure to read it stops the pass and says why.
    pub(crate) fn clear(&self, sources: &[&str]) -> Result<(), DaemonError> {
        let Some(check) = &self.hold else {
            return Ok(());
        };
        match check() {
            Ok(hold) if !hold.all && !sources.iter().any(|source| hold.blocks(source)) => Ok(()),
            _ => Err(DaemonError::Held),
        }
    }
}
