//! What gets masked, and the byte-level scan that masks it. The rules live in
//! `memoar-account-sync`, shared with the desktop app's account sync and the
//! browser extension, so every client masks the same way.

pub use memoar_account_sync::redaction::*;
