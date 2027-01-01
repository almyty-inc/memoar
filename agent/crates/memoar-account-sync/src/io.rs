//! The pass's side of the channel to its host: every effect the pass awaits,
//! and the replay that lets synchronous adapters be suspended at a request.

use std::cell::RefCell;
use std::future::Future;
use std::pin::Pin;
use std::task::{Context, Poll};

use chrono::{DateTime, Utc};

use crate::files::FileRef;
use crate::machine::{Action, Reply};
use crate::pacing::{Jitter, Limits};
use crate::service::{Request, Response, Summary, Transport, TransportError};
use crate::state::SyncState;
pub(crate) struct Inner {
    pub(crate) now: DateTime<Utc>,
    pub(crate) posted: Option<Action>,
    pub(crate) reply: Option<Reply>,
    pub(crate) sent: u32,
    pub(crate) jitter: Jitter,
    pub(crate) limits: Limits,
}

/// The pass's side of the channel to its host.
pub struct Io {
    pub(crate) inner: RefCell<Inner>,
}

/// One effect: posted on the first poll, ready once the host replied.
struct Perform<'a> {
    io: &'a Io,
    action: Option<Action>,
}

impl Future for Perform<'_> {
    type Output = Reply;

    fn poll(mut self: Pin<&mut Self>, _context: &mut Context<'_>) -> Poll<Reply> {
        let mut inner = self.io.inner.borrow_mut();
        if let Some(action) = self.action.take() {
            inner.posted = Some(action);
            inner.reply = None;
            return Poll::Pending;
        }
        inner.reply.take().map_or(Poll::Pending, Poll::Ready)
    }
}

/// Answers an adapter from recorded responses and notes the first request it
/// has no answer for.
///
/// Answers go by position: the n-th request of a run gets the n-th answer. An
/// adapter may build a request a little differently on every run (Gemini puts
/// a clock-derived `_reqid` in its URL), but which requests it makes follows
/// from the answers alone, so position is what identifies one.
struct Replay<'a> {
    recorded: &'a [Result<Response, TransportError>],
    at: usize,
    wanted: Option<Request>,
}

impl Transport for Replay<'_> {
    fn send(&mut self, request: &Request) -> Result<Response, TransportError> {
        if self.wanted.is_none()
            && let Some(answer) = self.recorded.get(self.at)
        {
            self.at += 1;
            return answer.clone();
        }
        if self.wanted.is_none() {
            self.wanted = Some(request.clone());
        }
        Err(TransportError::NotReady("suspended".to_owned()))
    }
}

impl Io {
    pub(crate) fn new(now: DateTime<Utc>, jitter: Jitter, limits: Limits) -> Self {
        Self {
            inner: RefCell::new(Inner {
                now,
                posted: None,
                reply: None,
                sent: 0,
                jitter,
                limits,
            }),
        }
    }

    async fn perform(&self, action: Action) -> Reply {
        Perform {
            io: self,
            action: Some(action),
        }
        .await
    }

    /// The time the host gave with the last step.
    pub fn now(&self) -> DateTime<Utc> {
        self.inner.borrow().now
    }

    /// Requests sent to the host so far.
    pub fn sent(&self) -> u32 {
        self.inner.borrow().sent
    }

    /// One request, after the paced pause every request but the first waits.
    pub async fn send(&self, request: Request) -> Result<Response, TransportError> {
        let pause = {
            let mut inner = self.inner.borrow_mut();
            let (low, high) = (inner.limits.min_delay, inner.limits.max_delay);
            (inner.sent > 0).then(|| inner.jitter.between(low, high))
        };
        if let Some(pause) = pause {
            self.perform(Action::Wait(pause)).await;
        }
        self.inner.borrow_mut().sent += 1;
        match self.perform(Action::Fetch(request)).await {
            Reply::Response(answer) => answer,
            _ => Err(TransportError::Script(
                "the host answered a request with something else".to_owned(),
            )),
        }
    }

    /// Runs a synchronous adapter call, suspending it at each request it has
    /// no answer for yet.
    pub async fn call<T>(&self, mut adapter: impl FnMut(&mut dyn Transport) -> T) -> T {
        let mut recorded = Vec::new();
        loop {
            let mut replay = Replay {
                recorded: &recorded,
                at: 0,
                wanted: None,
            };
            let out = adapter(&mut replay);
            let Some(request) = replay.wanted else {
                return out;
            };
            recorded.push(self.send(request).await);
        }
    }

    pub async fn store(&self, summary: &Summary, bytes: &[u8]) -> Result<(), String> {
        let action = Action::Store {
            summary: summary.clone(),
            bytes: bytes.to_vec(),
        };
        match self.perform(action).await {
            Reply::Kept(result) => result,
            _ => Err("the host did not say whether it kept the conversation".to_owned()),
        }
    }

    pub async fn store_file(
        &self,
        file: &FileRef,
        bytes: &[u8],
        content_type: Option<&str>,
    ) -> Result<(), String> {
        let action = Action::StoreFile {
            file: file.clone(),
            bytes: bytes.to_vec(),
            content_type: content_type.map(str::to_owned),
        };
        match self.perform(action).await {
            Reply::Kept(result) => result,
            _ => Err("the host did not say whether it kept the file".to_owned()),
        }
    }

    pub async fn stored(&self, id: &str) -> Option<Vec<u8>> {
        match self.perform(Action::Stored { id: id.to_owned() }).await {
            Reply::Stored(bytes) => bytes,
            _ => None,
        }
    }

    pub async fn checkpoint(&self, state: &SyncState) {
        self.perform(Action::Checkpoint(Box::new(state.clone())))
            .await;
    }
}
