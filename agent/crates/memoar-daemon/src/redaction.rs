//! What gets masked, and the byte-level scan that masks it.

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::secret_catalogue::COMPILED_CATALOGUE;
use crate::secret_value::accepts;

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedactionConfig {
    pub secrets: bool,
    pub email_addresses: bool,
    pub home_paths: bool,
}

impl RedactionConfig {
    #[must_use]
    pub const fn disabled() -> Self {
        Self {
            secrets: false,
            email_addresses: false,
            home_paths: false,
        }
    }

    #[must_use]
    pub const fn enabled(self) -> bool {
        self.secrets || self.email_addresses || self.home_paths
    }
}

#[derive(Debug, Clone)]
pub(crate) struct RedactedBytes {
    /// False when the bytes could not be read as text, so no pattern was applied.
    pub(crate) scanned: bool,
    pub(crate) bytes: Vec<u8>,
    pub(crate) replacements: u32,
}

pub(crate) fn redact_bytes(bytes: &[u8], config: RedactionConfig) -> RedactedBytes {
    if !config.enabled() {
        return RedactedBytes {
            bytes: bytes.to_vec(),
            replacements: 0,
            scanned: true,
        };
    }
    let Ok(mut text) = String::from_utf8(bytes.to_vec()) else {
        // Not text we can rewrite. Returning the bytes untouched here is what
        // the caller must not do silently: see redact_artifact, which scans a
        // lossy view and refuses the artifact if anything matches.
        return RedactedBytes {
            bytes: bytes.to_vec(),
            replacements: 0,
            scanned: false,
        };
    };
    let mut replacements = 0_u32;
    if config.secrets {
        // The catalogue is shared with the archive's scanner and held to the
        // same fixture, so the two halves agree on what a credential looks
        // like. See secret_catalogue.rs.
        replacements = mask_secrets(&mut text);
    }
    if config.email_addresses {
        replacements = replacements.saturating_add(mask_emails(&mut text));
    }
    if config.home_paths {
        static RULES: std::sync::LazyLock<[(Regex, &str); 4]> = std::sync::LazyLock::new(|| {
            [
                // Backslash excluded for the same reason as the secret rules above: a
                // path inside a JSON-encoded string is followed by `\"`, and eating the
                // backslash leaves a quote that closes the string. This is why captured
                // transcripts read `/home/[REDACTED_USER]/obt` and then stopped parsing.
                (r#"/(?:Users|home)/[^/\s\"'\\]+"#, "/home/[REDACTED_USER]"),
                // Claude flattens absolute project paths into directory names.
                // The delimiter also occurs inside usernames, so mask the full slug.
                (r"-(?:Users|home)-[\w.-]+", "[REDACTED_PROJECT]"),
                (
                    r"(?i)%2F(?:Users|home)%2F[\w.-]+",
                    "%2Fhome%2F[REDACTED_USER]",
                ),
                (
                    r#"(?i)[A-Z]:\\Users\\[^\\\s\"']+"#,
                    "C:\\Users\\[REDACTED_USER]",
                ),
            ]
            .map(|(pattern, value)| (Regex::new(pattern).expect("static path pattern"), value))
        });
        for (regex, value) in RULES.iter() {
            if let Some((masked, count)) =
                mask_runs(&text, regex, value, std::iter::once((0, text.as_str())))
            {
                text = masked;
                replacements = replacements.saturating_add(count);
            }
        }
    }
    RedactedBytes {
        bytes: text.into_bytes(),
        replacements,
        scanned: true,
    }
}

// Only runs containing '@' can match. Keep whole runs, including adjacent
// Unicode characters, so both word boundaries and greedy matches are
// identical to a scan over the entire transcript. This avoids running the
// Unicode regex engine over large embedded images and tool results.
const EMAIL: &str = r"\b[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b";

fn email_windows(text: &str) -> impl Iterator<Item = (usize, &str)> {
    let separator = |b: &u8| {
        b.is_ascii_whitespace()
            || matches!(
                *b,
                b'"' | b',' | b':' | b';' | b'<' | b'>' | b'(' | b')' | b'[' | b']'
            )
    };
    let bytes = text.as_bytes();
    let mut end = 0;
    text.match_indices('@').filter_map(move |(at, _)| {
        if at < end {
            return None;
        }
        let start = bytes[end..at]
            .iter()
            .rposition(separator)
            .map_or(end, |i| end + i + 1);
        end = bytes[at..]
            .iter()
            .position(separator)
            .map_or(text.len(), |i| at + i);
        Some((start, &text[start..end]))
    })
}

fn mask_emails(text: &mut String) -> u32 {
    static REGEX: std::sync::LazyLock<Regex> =
        std::sync::LazyLock::new(|| Regex::new(EMAIL).expect("static email pattern"));
    if let Some((masked, count)) = mask_runs(text, &REGEX, "[REDACTED_EMAIL]", email_windows(text))
    {
        *text = masked;
        count
    } else {
        0
    }
}

fn mask_runs<'a>(
    text: &str,
    regex: &Regex,
    marker: &str,
    windows: impl Iterator<Item = (usize, &'a str)>,
) -> Option<(String, u32)> {
    let mut out = String::new();
    let mut last = 0;
    let mut count = 0_u32;
    for (offset, window) in windows {
        for found in regex.find_iter(window) {
            let start = offset + found.start();
            let matched = found.as_str();
            let prefix = &text[..start];
            let escapes = prefix.bytes().rev().take_while(|&b| b == b'\\').count();
            // In JSON, the n of \n (or u of \u000a) immediately before
            // an email is also a legal first letter of an address.
            // Consuming it leaves an invalid backslash before '['.
            let value = matched.as_bytes();
            let keep = match value {
                [b'n' | b'r' | b't' | b'f' | b'b', ..] if escapes % 2 == 1 => 1,
                [b'u', a, b, c, d, ..]
                    if escapes % 2 == 1 && [a, b, c, d].iter().all(|v| v.is_ascii_hexdigit()) =>
                {
                    5
                }
                _ => 0,
            };

            if last == 0 {
                out.reserve(text.len());
            }
            out.push_str(&text[last..start + keep]);
            out.push_str(marker);
            last = offset + found.end();
            count = count.saturating_add(1);
        }
    }
    if last == 0 {
        return None;
    }
    out.push_str(&text[last..]);
    Some((out, count))
}

/// Whether a lossy reading of non-UTF-8 bytes trips any enabled pattern.
///
/// Used only to decide whether to refuse an artifact, never to rewrite one:
/// replacing text in a lossy view and writing it back would mangle every byte
/// that did not survive the conversion.
pub(crate) fn contains_secret_lossy(bytes: &[u8], config: RedactionConfig) -> bool {
    let text = String::from_utf8_lossy(bytes);
    let probe = redact_bytes(text.as_bytes(), config);
    probe.replacements > 0
}

/// The same question asked of text stored two bytes to the character.
///
/// UTF-16 is the hole `contains_secret_lossy` does not cover. ASCII encoded as
/// UTF-16 is *valid UTF-8* — every other byte is a NUL, and a NUL is a legal
/// code point — so `redact_bytes` reports the artifact scanned, the patterns
/// find nothing because every character is separated by a NUL, and the
/// fail-closed check never runs because it only fires on bytes that are not
/// UTF-8 at all. A key in a UTF-16 log went up verbatim under a receipt saying
/// it had been scanned.
///
/// Only the ASCII range is decoded, because that is all a secret pattern
/// matches, and this is a detector rather than a decoder: the answer feeds a
/// refusal, never a rewrite.
pub(crate) fn contains_secret_utf16(bytes: &[u8], config: RedactionConfig) -> bool {
    [true, false].into_iter().any(|little_endian| {
        let decoded: String = bytes
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&pair| {
                let unit = if little_endian {
                    u16::from_le_bytes(pair)
                } else {
                    u16::from_be_bytes(pair)
                };
                if unit < 128 { unit as u8 as char } else { ' ' }
            })
            .collect();
        redact_bytes(decoded.as_bytes(), config).replacements > 0
    })
}

/// Whether these bytes are plausibly text stored two bytes to the character.
///
/// A byte-order mark settles it. Without one, a NUL is the tell: real UTF-8
/// text does not contain them, and UTF-16 ASCII is half NULs.
pub(crate) fn looks_like_utf16(bytes: &[u8]) -> bool {
    if bytes.starts_with(&[0xFF, 0xFE]) || bytes.starts_with(&[0xFE, 0xFF]) {
        return true;
    }
    let sample = &bytes[..bytes.len().min(4096)];
    if sample.len() < 4 {
        return false;
    }
    let nuls = sample.iter().filter(|byte| **byte == 0).count();
    nuls * 4 >= sample.len()
}

/// Masks every rule's matches in order, and returns how many were masked.
///
/// A rule with a group named `secret` masks only that group and leaves the rest
/// of its match, such as the key in `password=…`, in place.
pub(crate) fn mask_secrets(text: &mut String) -> u32 {
    let mut replacements = 0_u32;
    for compiled in COMPILED_CATALOGUE.iter() {
        let mut output = String::new();
        let mut last = 0;
        let mut found = 0_u32;
        for captures in compiled.regex.captures_iter(text) {
            // A type name, a variable or a placeholder where a secret would be.
            if !accepts(compiled.rule.value_check, &captures) {
                continue;
            }
            let whole = captures.get(0).expect("group 0 always participates");
            let secret = captures.name("secret").unwrap_or(whole);
            if found == 0 {
                output.reserve(text.len());
            }
            output.push_str(&text[last..secret.start()]);
            output.push_str(compiled.rule.kind.marker());
            output.push_str(&text[secret.end()..whole.end()]);
            last = whole.end();
            found = found.saturating_add(1);
        }
        if found > 0 {
            output.push_str(&text[last..]);
            *text = output;
            replacements = replacements.saturating_add(found);
        }
    }
    replacements
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn email_windows_preserve_matches_and_skip_unrelated_payloads() {
        let regex = Regex::new(EMAIL).unwrap();
        let sample = [
            "élève@example.test",
            "abc@example.testé",
            "test+one@example.test",
            r"\nabc@example.test",
            r"\u000aabc@example.test",
            "a@b.co.c@x.eu",
            "a@b.co!c@d.io",
            "雪a@b.test",
            "@@ab@example.test",
            "e@local",
            "a.@b.co",
            "a@b.c",
            "x@y.test\nsecond@work.example",
        ];
        for separator in (0u8..=127).map(char::from).chain(['🚲', 'é', '界']) {
            let text = sample.join(&separator.to_string());
            let expected: Vec<_> = regex.find_iter(&text).map(|m| m.range()).collect();
            let actual: Vec<_> = email_windows(&text)
                .flat_map(|(base, s)| {
                    regex
                        .find_iter(s)
                        .map(move |m| base + m.start()..base + m.end())
                })
                .collect();
            assert_eq!(actual, expected, "{separator:?}");
        }
        let text = format!("雪 \"{}\" name@example.test", "A".repeat(1024 * 1024));
        assert_eq!(
            email_windows(&text).map(|(_, s)| s.len()).sum::<usize>(),
            "name@example.test".len()
        );
    }

    #[test]
    fn large_transcript_email_mask_matches_full_scan() {
        let payload = "Az0/+".repeat(400_000);
        let mut text = format!("雪 \"{payload}\" example@example.test, a+b@example.test");
        let regex = Regex::new(EMAIL).unwrap();
        let now = std::time::Instant::now();
        let reference = regex.replace_all(&text, "[REDACTED_EMAIL]").into_owned();
        let full = now.elapsed();
        let now = std::time::Instant::now();
        assert_eq!(mask_emails(&mut text), 2);
        eprintln!(
            "email masking, 2 MB: full {full:?}, candidate runs {:?}",
            now.elapsed()
        );
        assert!(text == reference);
    }
}
