//! Whether a matched value is a secret or only stands where one would.
//!
//! The archive holds the same checks in `server/src/secret-value.ts`, with the
//! reasons written out. The shared corpus in
//! `server/test/fixtures/secret-scanner/corpus.json` holds both sides to them.
//! Every test here is on chars and ASCII classes, which is what the
//! TypeScript side counts too, so the two agree on any input.

use regex::Captures;

/// What a rule's matched value must look like to be kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ValueCheck {
    /// Every rule: drops `xxxxx` runs and "example" keys.
    Placeholder,
    /// A key/value or header value: random-looking, not a type or reference.
    Assigned,
    /// The password of a URL: not the user, a local default or a placeholder.
    UrlPassword,
}

impl ValueCheck {
    /// The name the fixture uses. Only the parity test reads it.
    #[cfg(test)]
    #[must_use]
    pub(crate) const fn name(self) -> Option<&'static str> {
        match self {
            Self::Placeholder => None,
            Self::Assigned => Some("assigned"),
            Self::UrlPassword => Some("url-password"),
        }
    }
}

const PLACEHOLDER_WORDS: &[&str] = &[
    "xxxx",
    "example",
    "placeholder",
    "changeme",
    "change_me",
    "change-me",
    "your",
    "redacted",
    "dummy",
    "sample",
    "replace",
    "password",
    "passwd",
    "secret",
    "insert",
    "todo",
];

const CODE_FRAGMENTS: &[&str] = &[
    "://", "(", ")", "<", ">", "${", "{{", "}}", "***", "...", "\u{2026}",
];

const REFERENCE_STARTS: &str = "$%<{(@&*!#~/.`?";

const DESCRIPTIVE_KEY_ENDINGS: &[&str] = &[
    "path", "file", "filename", "dir", "name", "env", "var", "ref", "url", "uri", "length", "len",
    "field", "type", "header", "hint", "label", "prompt", "policy", "enabled", "scan", "count",
    "mode",
];

const DEV_PASSWORDS: &[&str] = &[
    "password",
    "pass",
    "passwd",
    "pwd",
    "secret",
    "changeme",
    "example",
    "postgres",
    "root",
    "admin",
    "guest",
    "test",
    "dev",
    "local",
    "localhost",
    "mysql",
    "redis",
    "user",
    "username",
    "default",
];

const URL_FRAGMENTS: &[&str] = &[
    "${",
    "{{",
    "<",
    ">",
    "***",
    "xxxx",
    "...",
    "\u{2026}",
    "your",
    "example",
    "placeholder",
];

fn is_placeholder_secret(secret: &str) -> bool {
    let lower = secret.to_ascii_lowercase();
    lower.contains("xxxxx") || lower.contains("example")
}

fn looks_random(part: &str) -> bool {
    part.chars().count() >= 12
        && part.chars().any(|c| c.is_ascii_uppercase())
        && part.chars().any(|c| c.is_ascii_lowercase())
        && part.chars().any(|c| c.is_ascii_digit())
}

fn is_dotted_identifier(value: &str) -> bool {
    let parts: Vec<&str> = value.split('.').collect();
    parts.len() >= 2
        && parts.iter().all(|part| {
            part.chars()
                .next()
                .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
                && part.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
                && !looks_random(part)
        })
}

fn is_env_name(value: &str) -> bool {
    value.chars().next().is_some_and(|c| c.is_ascii_uppercase())
        && value.contains('_')
        && value
            .chars()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
}

fn is_word_list(value: &str) -> bool {
    let parts: Vec<&str> = value.split(['-', '_', '.']).collect();
    parts.len() >= 2
        && parts.iter().all(|part| {
            if part.is_empty() {
                return false;
            }
            let letters = part.chars().take_while(char::is_ascii_lowercase).count();
            let rest: Vec<char> = part.chars().skip(letters).collect();
            rest.len() <= 4 && rest.iter().all(char::is_ascii_digit)
        })
}

fn is_random_letters(value: &str) -> bool {
    let upper = value.chars().filter(char::is_ascii_uppercase).count();
    let lower = value.chars().filter(char::is_ascii_lowercase).count();
    let mut run = 0_usize;
    let mut longest = 0_usize;
    for c in value.chars() {
        run = if c.is_ascii_lowercase() { run + 1 } else { 0 };
        longest = longest.max(run);
    }
    value.chars().count() >= 20 && upper >= 4 && lower >= 4 && longest <= 4
}

fn assigned_value(value: &str, key: Option<&str>) -> bool {
    let chars: Vec<char> = value.chars().collect();
    if chars.len() < 8 {
        return false;
    }
    if let Some(key) = key {
        let normalized: String = key
            .to_ascii_lowercase()
            .chars()
            .filter(char::is_ascii_alphanumeric)
            .collect();
        if DESCRIPTIVE_KEY_ENDINGS
            .iter()
            .any(|ending| normalized.ends_with(ending))
        {
            return false;
        }
    }
    if REFERENCE_STARTS.contains(chars[0]) {
        return false;
    }
    if CODE_FRAGMENTS
        .iter()
        .any(|fragment| value.contains(fragment))
    {
        return false;
    }
    let lower = value.to_ascii_lowercase();
    if PLACEHOLDER_WORDS.iter().any(|word| lower.contains(word)) {
        return false;
    }
    if chars.iter().all(char::is_ascii_digit) {
        return false;
    }
    if is_dotted_identifier(value) || is_env_name(value) || is_word_list(value) {
        return false;
    }
    if chars
        .iter()
        .all(|c| c.is_ascii_alphabetic() || matches!(c, '_' | '-' | '.'))
        && !is_random_letters(value)
    {
        return false;
    }
    let mut distinct = chars.clone();
    distinct.sort_unstable();
    distinct.dedup();
    distinct.len() >= 6
}

fn url_password(password: &str, user: Option<&str>) -> bool {
    let chars: Vec<char> = password.chars().collect();
    if chars.len() < 4 {
        return false;
    }
    let lower = password.to_ascii_lowercase();
    if user.is_some_and(|user| lower == user.to_ascii_lowercase()) {
        return false;
    }
    if "$%<{*".contains(chars[0]) {
        return false;
    }
    if URL_FRAGMENTS
        .iter()
        .any(|fragment| lower.contains(fragment))
    {
        return false;
    }
    if DEV_PASSWORDS.contains(&lower.as_str()) {
        return false;
    }
    !(chars.len() <= 5 && chars.iter().all(char::is_ascii_digit))
}

/// Whether a match stays a secret, given its rule's check.
///
/// The value is the `secret` group, or the whole match without one. The
/// context is the `key` group, or else the `user` group.
pub(crate) fn accepts(check: ValueCheck, captures: &Captures<'_>) -> bool {
    let whole = captures.get(0).map_or("", |m| m.as_str());
    let secret = captures.name("secret").map_or(whole, |m| m.as_str());
    if is_placeholder_secret(secret) {
        return false;
    }
    let context = captures
        .name("key")
        .or_else(|| captures.name("user"))
        .map(|m| m.as_str());
    match check {
        ValueCheck::Placeholder => true,
        ValueCheck::Assigned => assigned_value(secret, context),
        ValueCheck::UrlPassword => url_password(secret, context),
    }
}
