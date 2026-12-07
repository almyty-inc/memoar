//! "Receive sessions sent to this computer": `memoar listen`, run inside the
//! app while it is open and signed in.
//!
//! "Continue in another agent" in the web app sends a converted session to a
//! computer, and the computer's listener writes it where that agent reads it.
//! The listener is the CLI's own, run again whenever it stops. One runs per
//! process ([`receiver`]), and the CLI's lock keeps it to one per data
//! directory: a `memoar listen` already running in a terminal keeps the
//! channel, and the app says so and waits for it to stop.

use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use memoar_cli::{AppError, Command, EXIT_LOCKED, EXIT_NOT_INITIALIZED, ListenArgs};

use super::{run, said};
use crate::paths::Paths;

/// What receiving is doing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Receiving {
    Off,
    SignedOut,
    Listening,
    /// Another listener has this computer's channel: its process id, when
    /// it wrote one.
    Elsewhere(Option<u32>),
    Retrying(String),
}

impl Receiving {
    #[must_use]
    pub fn words(&self) -> String {
        match self {
            Self::Off => "Off. Sessions sent here wait in the archive until this is on.".to_owned(),
            Self::SignedOut => "Waiting for sign-in.".to_owned(),
            Self::Listening => {
                "On. Sessions sent to this computer are written here as they arrive.".to_owned()
            }
            Self::Elsewhere(pid) => {
                let process = pid
                    .map(|pid| format!(" (process {pid})"))
                    .unwrap_or_default();
                format!(
                    "memoar listen is already running on this computer{process}, so it receives the sessions sent here. The app takes over when it stops."
                )
            }
            Self::Retrying(why) => format!("Cannot listen right now, trying again soon. {why}"),
        }
    }
}

/// How long the loop waits between attempts. Tests shorten them.
#[derive(Debug, Clone, Copy)]
pub struct Timing {
    /// After the archive closed the stream, or it timed out after a while.
    pub reconnect: Duration,
    /// While signed out, or another listener has the channel.
    pub idle: Duration,
    /// After the first failure. Doubles up to `idle` times four.
    pub retry: Duration,
    /// A stream open at least this long ended normally, whatever it said.
    pub long: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            reconnect: Duration::from_secs(1),
            idle: Duration::from_secs(30),
            retry: Duration::from_secs(15),
            long: Duration::from_secs(60),
        }
    }
}

/// One listening attempt: returns when the stream ends.
pub type Attempt = fn(&Paths) -> Result<(), AppError>;

struct Inner {
    want: bool,
    alive: bool,
    state: Receiving,
}

/// The listener's switch and its state, shared with the thread that runs it.
pub struct Receiver {
    inner: Mutex<Inner>,
    timing: Timing,
    attempt: Attempt,
}

fn listen_once(paths: &Paths) -> Result<(), AppError> {
    let args = ListenArgs {
        max_commands: 0,
        idle_timeout_seconds: 0,
    };
    run(paths, Command::Listen(args)).map(|_| ())
}

/// The process's one receiver.
pub fn receiver() -> &'static Arc<Receiver> {
    static ONE: OnceLock<Arc<Receiver>> = OnceLock::new();
    ONE.get_or_init(|| Receiver::new(Timing::default(), listen_once))
}

/// The process id in the CLI's "(process 123)".
fn pid_in(message: &str) -> Option<u32> {
    let (_, after) = message.split_once("(process ")?;
    after.split(')').next()?.trim().parse().ok()
}

fn signed_in(paths: &Paths) -> bool {
    paths.credentials_file().is_file() && paths.config_dir.join("config.json").is_file()
}

impl Receiver {
    #[must_use]
    pub fn new(timing: Timing, attempt: Attempt) -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(Inner {
                want: false,
                alive: false,
                state: Receiving::Off,
            }),
            timing,
            attempt,
        })
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    #[must_use]
    pub fn state(&self) -> Receiving {
        self.lock().state.clone()
    }

    fn put(&self, state: Receiving) {
        let mut inner = self.lock();
        if inner.want {
            inner.state = state;
        }
    }

    /// Turns receiving on or off. Off takes effect when the attempt under
    /// way ends, and nothing new starts after it.
    pub fn set(self: &Arc<Self>, on: bool, paths: &Paths) {
        let mut inner = self.lock();
        inner.want = on;
        if !on {
            inner.state = Receiving::Off;
            return;
        }
        if inner.alive {
            // The thread is still inside the attempt it was making when
            // turned off, which goes on listening. It corrects this when that
            // attempt ends.
            inner.state = Receiving::Listening;
            return;
        }
        inner.alive = true;
        drop(inner);
        let me = Arc::clone(self);
        let paths = paths.clone();
        thread::spawn(move || me.work(&paths));
    }

    /// Whether to go round again. Ends the thread, under the lock, when not:
    /// a `set(true)` racing it either sees it alive or starts a new one.
    fn keep_going(&self) -> bool {
        let mut inner = self.lock();
        if !inner.want {
            inner.alive = false;
        }
        inner.want
    }

    fn pause(&self, wait: Duration) {
        let until = Instant::now() + wait;
        while Instant::now() < until && self.lock().want {
            thread::sleep(Duration::from_millis(50).min(wait));
        }
    }

    fn work(&self, paths: &Paths) {
        let mut failures = 0_u32;
        while self.keep_going() {
            if !signed_in(paths) {
                self.put(Receiving::SignedOut);
                self.pause(self.timing.reconnect);
                continue;
            }
            self.put(Receiving::Listening);
            let started = Instant::now();
            let result = (self.attempt)(paths);
            let wait = match result {
                Ok(()) => {
                    failures = 0;
                    self.timing.reconnect
                }
                Err(error) if error.exit_code == EXIT_LOCKED => {
                    self.put(Receiving::Elsewhere(pid_in(&error.message)));
                    self.timing.idle
                }
                Err(error) if error.exit_code == EXIT_NOT_INITIALIZED => {
                    self.put(Receiving::SignedOut);
                    self.timing.reconnect
                }
                // The stream has a deadline of its own and ends with an error
                // when it passes. After a long stream that is no failure.
                Err(_) if started.elapsed() >= self.timing.long => {
                    failures = 0;
                    self.timing.reconnect
                }
                Err(error) => {
                    failures += 1;
                    self.put(Receiving::Retrying(said(&error)));
                    let doubled = self.timing.retry * 2_u32.pow(failures.min(4) - 1);
                    doubled.min(self.timing.idle * 4)
                }
            };
            self.pause(wait);
        }
    }
}

#[cfg(test)]
#[path = "receive_tests.rs"]
mod tests;
