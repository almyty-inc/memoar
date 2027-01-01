//! One pass as a step machine: the host asks [`Machine::next`] what to do,
//! does it, and hands the answer to [`Machine::feed`].
//!
//! The pass is written as ordinary sequential code ([`crate::engine`]) that
//! awaits each effect through [`Io`]. Nothing here is a runtime: the future is
//! polled once per step with a no-op waker, and it is pending exactly when it
//! waits for the host. That keeps the pass readable and lets a blocking host
//! (the desktop app) and an asynchronous one (JavaScript) drive the same code.
//!
//! The service adapters stay synchronous: they take a [`Transport`] and call
//! `send`. [`Io::call`] runs an adapter against the answers it has so far. When
//! the adapter asks for one more, the call is suspended, the request goes to
//! the host, and the adapter runs again from the start with the answer
//! recorded. Which requests an adapter makes follows from the answers it got,
//! so answers are replayed by position. Most calls make one or two requests;
//! one that reads n pages (Gemini) runs n + 1 times, cheap next to the
//! requests themselves, which are paced seconds apart.

use std::future::Future;
use std::pin::Pin;
use std::rc::Rc;
use std::task::{Context, Poll, Waker};
use std::time::Duration;

use chrono::{DateTime, Utc};

use crate::engine::Outcome;
use crate::files::FileRef;
pub use crate::io::Io;
use crate::pacing::{Jitter, Limits};
use crate::service::{Request, Response, Service, Summary, TransportError};
use crate::state::SyncState;

/// What the pass needs the host to do next.
#[derive(Debug, Clone, PartialEq)]
pub enum Action {
    /// Send this request from the signed-in session; feed [`Reply::Response`].
    Fetch(Request),
    /// Wait this long before the next request, then call `next` again.
    Wait(Duration),
    /// Keep one conversation for upload; feed [`Reply::Kept`].
    Store { summary: Summary, bytes: Vec<u8> },
    /// Keep one attachment file for upload; feed [`Reply::Kept`].
    StoreFile {
        file: FileRef,
        bytes: Vec<u8>,
        content_type: Option<String>,
    },
    /// The bytes of a conversation kept earlier, if the host still has them;
    /// feed [`Reply::Stored`].
    Stored { id: String },
    /// Save this state, so a pass cut short keeps its progress; feed
    /// [`Reply::Saved`].
    Checkpoint(Box<SyncState>),
    /// The pass is over: [`Machine::finish`] has the result.
    Done,
}

/// The host's answer to the last action.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Reply {
    Response(Result<Response, TransportError>),
    Kept(Result<(), String>),
    Stored(Option<Vec<u8>>),
    Saved,
    Woke,
}

/// What a finished pass leaves: the new state, what it did, and the jitter
/// generator, so a host can carry it into the next pass.
#[derive(Debug, Clone)]
pub struct Finished {
    pub state: SyncState,
    pub outcome: Outcome,
    pub jitter: Jitter,
}

type Pass<'a> = Pin<Box<dyn Future<Output = (SyncState, Outcome)> + 'a>>;

/// One pass over one service, driven by its host.
pub struct Machine<'a> {
    io: Rc<Io>,
    pass: Pass<'a>,
    finished: Option<(SyncState, Outcome)>,
}

impl<'a> Machine<'a> {
    /// A pass over `service` from `state`, at `now`.
    #[must_use]
    pub fn new(
        service: &'a dyn Service,
        state: SyncState,
        limits: Limits,
        jitter: Jitter,
        now: DateTime<Utc>,
    ) -> Self {
        let io = Rc::new(Io::new(now, jitter, limits.slowed(state.slowdown)));
        let pass_io = Rc::clone(&io);
        let pass =
            Box::pin(
                async move { crate::engine::pass_over(service, &pass_io, state, limits).await },
            );
        Self {
            io,
            pass,
            finished: None,
        }
    }

    /// The next action, with the time now. A `Wait` counts as over once
    /// `next` is called again. Any other action must be answered with
    /// [`Machine::feed`] first; until it is, `next` returns it again.
    pub fn next(&mut self, now: DateTime<Utc>) -> Action {
        if self.finished.is_some() {
            return Action::Done;
        }
        {
            let mut inner = self.io.inner.borrow_mut();
            inner.now = now;
            if inner.reply.is_none() {
                match &inner.posted {
                    Some(Action::Wait(_)) => inner.reply = Some(Reply::Woke),
                    Some(action) => return action.clone(),
                    None => {}
                }
            }
            inner.posted = None;
        }
        let mut context = Context::from_waker(Waker::noop());
        match self.pass.as_mut().poll(&mut context) {
            Poll::Ready(result) => {
                self.finished = Some(result);
                Action::Done
            }
            Poll::Pending => self
                .io
                .inner
                .borrow()
                .posted
                .clone()
                .unwrap_or(Action::Done),
        }
    }

    /// The host's answer to the action `next` returned.
    pub fn feed(&mut self, reply: Reply) {
        self.io.inner.borrow_mut().reply = Some(reply);
    }

    /// The result, once `next` returned [`Action::Done`].
    #[must_use]
    pub fn finish(self) -> Option<Finished> {
        let jitter = self.io.inner.borrow().jitter.clone();
        self.finished.map(|(state, outcome)| Finished {
            state,
            outcome,
            jitter,
        })
    }
}
