//! Whether the password of a credential URL is a secret.
//!
//! The archive holds the same checks in `server/src/secret-url.ts`, with the
//! reasons written out. A password on a loopback or compose service host is
//! kept only when it looks generated, so the thousands of local development
//! database URLs in agent transcripts are not findings and a random password
//! on a local box still is.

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

/// Words a person types into a local password and a generator almost never emits.
const HUMAN_WORDS: &[&str] = &[
    "pass", "pwd", "secret", "changeme", "admin", "local", "test", "dev", "demo", "root", "qwerty",
    "welcome",
];

/// Hosts that only ever mean this machine.
const LOOPBACK_HOSTS: &[&str] = &[
    "localhost",
    "0.0.0.0",
    "::1",
    "[::1]",
    "host.docker.internal",
];

const MIN_ENTROPY: f64 = 3.2;
const MIN_STRONG_LENGTH: usize = 16;
const MIN_TWO_CLASS_LENGTH: usize = 24;

/// `tls-cert`, `memoar-api-tls-2024`: lowercase words joined by separators.
pub(crate) fn is_word_list(value: &str) -> bool {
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

/// Shannon entropy in bits per char, summed in first-seen order as the
/// TypeScript side's `Map` does, so both add the same terms in the same order.
#[allow(clippy::cast_precision_loss)]
fn entropy(chars: &[char]) -> f64 {
    let mut counts: Vec<(char, usize)> = Vec::new();
    for &c in chars {
        match counts.iter_mut().find(|(seen, _)| *seen == c) {
            Some((_, count)) => *count += 1,
            None => counts.push((c, 1)),
        }
    }
    let total = chars.len() as f64;
    counts.iter().fold(0.0, |bits, &(_, count)| {
        let share = count as f64 / total;
        bits - share * share.log2()
    })
}

/// Whether the host is this machine, a compose service or a template.
pub(crate) fn is_local_host(host: &str) -> bool {
    let lower = host.to_ascii_lowercase();
    if lower.starts_with('$') || lower.contains(['{', '<', '%']) {
        return true;
    }
    if lower.starts_with('[') {
        return LOOPBACK_HOSTS.contains(&lower.as_str());
    }
    let name: String = lower
        .chars()
        .take_while(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "._-".contains(*c))
        .collect();
    let name = name.trim_end_matches('.');
    if LOOPBACK_HOSTS.contains(&name) || name.ends_with(".localhost") {
        return true;
    }
    if name.starts_with("127.") && name.chars().all(|c| c.is_ascii_digit() || c == '.') {
        return true;
    }
    !name.contains('.')
}

/// Whether a password looks generated: long, mixed, varied and free of the
/// words and names people put in a password they type.
pub(crate) fn is_generated_password(password: &str, user: Option<&str>) -> bool {
    let chars: Vec<char> = password.chars().collect();
    if chars.len() < MIN_STRONG_LENGTH || is_word_list(password) {
        return false;
    }
    let lower = password.to_ascii_lowercase();
    if HUMAN_WORDS.iter().any(|word| lower.contains(word)) {
        return false;
    }
    if user
        .is_some_and(|user| user.chars().count() >= 3 && lower.contains(&user.to_ascii_lowercase()))
    {
        return false;
    }
    let classes = [
        chars.iter().any(char::is_ascii_lowercase),
        chars.iter().any(char::is_ascii_uppercase),
        chars.iter().any(char::is_ascii_digit),
        chars.iter().any(|c| !c.is_ascii_alphanumeric()),
    ]
    .iter()
    .filter(|present| **present)
    .count();
    if classes < 2 || (classes == 2 && chars.len() < MIN_TWO_CLASS_LENGTH) {
        return false;
    }
    entropy(&chars) >= MIN_ENTROPY
}

/// Whether a URL password stays a finding, given the user and host beside it.
pub(crate) fn url_password(password: &str, user: Option<&str>, host: Option<&str>) -> bool {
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
    if chars.len() <= 5 && chars.iter().all(char::is_ascii_digit) {
        return false;
    }
    host.is_none_or(|host| !is_local_host(host) || is_generated_password(password, user))
}
