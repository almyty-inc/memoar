//! How fast account sync asks: the limits, the jitter and the clock. The
//! rules are pure logic in `memoar-account-sync`. The system clock, which
//! sleeps, is this app's.

use std::time::Duration;

use chrono::{DateTime, Utc};

pub use memoar_account_sync::pacing::*;

pub struct SystemClock;

impl Clock for SystemClock {
    fn now(&self) -> DateTime<Utc> {
        Utc::now()
    }

    fn sleep(&self, duration: Duration) {
        std::thread::sleep(duration);
    }
}
