//! How fast account sync asks: one request at a time, a pause of a few
//! seconds with jitter between requests, a daily allowance, and a doubling wait
//! after the service says "too many".
//!
//! A person reading their own history in the site clicks through it at about
//! this pace. A first sync of a large account therefore takes days, which is
//! the intent.

use std::time::Duration;

use chrono::{DateTime, Utc};

use super::service::{Request, Response, Transport, TransportError};
use super::state::SyncState;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    pub min_delay: Duration,
    pub max_delay: Duration,
    /// Conversations fetched per service per day.
    pub daily_cap: u32,
    /// List pages read in one pass, a bound on a list that never ends.
    pub page_cap: u32,
    /// The first wait after a throttle, doubled for each one in a row.
    pub backoff: Duration,
    pub max_backoff: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            min_delay: Duration::from_secs(1),
            max_delay: Duration::from_secs(3),
            daily_cap: 400,
            page_cap: 200,
            backoff: Duration::from_secs(15 * 60),
            max_backoff: Duration::from_secs(24 * 60 * 60),
        }
    }
}

pub(super) struct Budget {
    pub slot: DateTime<Utc>,
    pub period: chrono::Duration,
    pub count: u32,
}
impl Limits {
    /// Spread the daily allowance across the day. Carry at most 12 credits
    /// through idle time so waking the machine cannot unleash a full backlog.
    pub(super) fn budget(&self, now: DateTime<Utc>, state: &SyncState) -> Budget {
        let period =
            chrono::Duration::seconds(i64::from(86400_u32.div_ceil(self.daily_cap.max(1))));
        let oldest = now - period * 11;
        let slot = state.next_slot.unwrap_or(oldest).max(oldest);
        let available = if slot > now {
            0
        } else {
            u32::try_from(1 + (now - slot).num_seconds() / period.num_seconds()).unwrap_or(0)
        };
        let count = available
            .min(12 >> state.slowdown.min(2))
            .min(self.daily_cap.saturating_sub(state.fetched_today));
        Budget {
            slot,
            period,
            count,
        }
    }

    pub(super) fn slowed(mut self, pressure: u32) -> Self {
        let factor = 1 << pressure.min(2);
        self.min_delay = self.min_delay.saturating_mul(factor);
        self.max_delay = self.max_delay.saturating_mul(factor);
        self
    }
    /// How long to wait after the `strikes`-th throttle in a row, or what the
    /// service requested when that wait is longer than our minimum.
    #[must_use]
    pub fn wait_after(&self, strikes: u32, asked: Option<Duration>) -> Duration {
        let doubled = self
            .backoff
            .saturating_mul(1_u32 << strikes.saturating_sub(1).min(16));
        // A short Retry-After on every pass can cause a large history to
        // be listed again every minute. Give repeated throttles a full rest.
        match asked {
            Some(wait) if strikes > 1 => wait.max(doubled.min(self.max_backoff)),
            Some(wait) => wait,
            None => doubled.min(self.max_backoff),
        }
    }
}

/// Time, which the tests replace so no test sleeps.
pub trait Clock {
    fn now(&self) -> DateTime<Utc>;
    fn sleep(&self, duration: Duration);
}

pub struct SystemClock;

impl Clock for SystemClock {
    fn now(&self) -> DateTime<Utc> {
        Utc::now()
    }

    fn sleep(&self, duration: Duration) {
        std::thread::sleep(duration);
    }
}

/// A small generator for the jitter. Not for anything secret.
pub struct Jitter(u64);

impl Jitter {
    #[must_use]
    pub fn seeded(seed: u64) -> Self {
        Self(seed | 1)
    }

    #[must_use]
    pub fn from_time() -> Self {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(1, |since| since.as_nanos());
        // Only the low bits vary from run to run, and only they are wanted.
        #[allow(clippy::cast_possible_truncation)]
        Self::seeded(nanos as u64)
    }

    fn next(&mut self) -> u64 {
        // xorshift64
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }

    /// A duration between `low` and `high`, both included.
    pub fn between(&mut self, low: Duration, high: Duration) -> Duration {
        let span = high.saturating_sub(low).as_millis();
        if span == 0 {
            return low;
        }
        let span = u64::try_from(span).unwrap_or(u64::MAX);
        low + Duration::from_millis(self.next() % (span + 1))
    }
}

/// A transport that waits between requests and counts them.
pub struct Paced<'a> {
    inner: &'a mut dyn Transport,
    clock: &'a dyn Clock,
    jitter: &'a mut Jitter,
    limits: Limits,
    pub sent: u32,
}

impl<'a> Paced<'a> {
    pub fn new(
        inner: &'a mut dyn Transport,
        clock: &'a dyn Clock,
        jitter: &'a mut Jitter,
        limits: Limits,
    ) -> Self {
        Self {
            inner,
            clock,
            jitter,
            limits,
            sent: 0,
        }
    }
}

impl Transport for Paced<'_> {
    fn send(&mut self, request: &Request) -> Result<Response, TransportError> {
        if self.sent > 0 {
            let pause = self
                .jitter
                .between(self.limits.min_delay, self.limits.max_delay);
            self.clock.sleep(pause);
        }
        self.sent += 1;
        self.inner.send(request)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_jitter_stays_within_its_bounds() {
        let mut jitter = Jitter::seeded(7);
        let (low, high) = (Duration::from_secs(1), Duration::from_secs(3));
        let all: Vec<_> = (0..500).map(|_| jitter.between(low, high)).collect();
        assert!(all.iter().all(|pause| *pause >= low && *pause <= high));
        assert!(all.iter().any(|pause| *pause < Duration::from_millis(1500)));
        assert!(all.iter().any(|pause| *pause > Duration::from_millis(2500)));
    }

    #[test]
    fn the_wait_doubles_and_stops_at_the_cap() {
        let limits = Limits::default();
        assert_eq!(limits.wait_after(1, None), Duration::from_secs(900));
        assert_eq!(limits.wait_after(2, None), Duration::from_secs(1800));
        assert_eq!(limits.wait_after(3, None), Duration::from_secs(3600));
        assert_eq!(limits.wait_after(40, None), limits.max_backoff);
        assert_eq!(
            limits.wait_after(1, Some(Duration::from_secs(120))),
            Duration::from_secs(120)
        );
        assert_eq!(
            limits.wait_after(1, Some(Duration::from_secs(10 * 24 * 3600))),
            Duration::from_secs(10 * 24 * 3600)
        );
        assert_eq!(
            limits.wait_after(2, Some(Duration::from_secs(2))),
            limits.backoff * 2
        );
    }
}
