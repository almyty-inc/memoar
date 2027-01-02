//! Masking one artifact before upload: the text rules of [`crate::redaction`]
//! plus the two refusals the capture agent makes, for text it cannot rewrite.

use crate::redaction::{
    RedactedBytes, RedactionConfig, contains_secret_lossy, contains_secret_utf16, looks_like_utf16,
    redact_bytes,
};

/// Bytes that could not be masked and appear to hold what a mask removes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Unscannable;

impl std::fmt::Display for Unscannable {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .write_str("the bytes are not text memoar can mask, and they appear to hold a secret")
    }
}

impl std::error::Error for Unscannable {}

/// Masks a text artifact, or refuses one that cannot be masked safely: bytes
/// that are not UTF-8, or text stored two bytes to the character, in which a
/// lossy reading shows something a mask would remove.
///
/// # Errors
/// [`Unscannable`] for such bytes.
pub fn mask_artifact(bytes: &[u8], config: RedactionConfig) -> Result<RedactedBytes, Unscannable> {
    let redacted = redact_bytes(bytes, config);
    if !config.enabled() {
        return Ok(redacted);
    }
    if redacted.replacements == 0 && looks_like_utf16(bytes) && contains_secret_utf16(bytes, config)
    {
        return Err(Unscannable);
    }
    if !redacted.scanned && contains_secret_lossy(bytes, config) {
        return Err(Unscannable);
    }
    Ok(redacted)
}

/// Whether a file's media type is text, which is what the masks reach.
#[must_use]
pub fn is_text_media(content_type: Option<&str>) -> bool {
    let Some(value) = content_type else {
        return false;
    };
    let essence = value
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    essence.starts_with("text/")
        || essence.ends_with("+json")
        || essence.ends_with("+xml")
        || matches!(
            essence.as_str(),
            "application/json"
                | "application/x-ndjson"
                | "application/xml"
                | "application/javascript"
                | "application/x-yaml"
                | "application/yaml"
                | "application/x-sh"
                | "application/sql"
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    const EMAILS: RedactionConfig = RedactionConfig {
        secrets: false,
        email_addresses: true,
        home_paths: false,
    };

    #[test]
    fn masks_text_and_refuses_what_it_cannot_rewrite() {
        let masked = mask_artifact("日本 dana@example.test".as_bytes(), EMAILS).unwrap();
        assert_eq!(masked.bytes, "日本 [REDACTED_EMAIL]".as_bytes());
        let mut lossy = vec![0xff];
        lossy.extend_from_slice(b" eve@example.test");
        assert_eq!(mask_artifact(&lossy, EMAILS).err(), Some(Unscannable));
        let utf16: Vec<u8> = "mail frank@example.test"
            .bytes()
            .flat_map(|byte| [byte, 0])
            .collect();
        assert_eq!(mask_artifact(&utf16, EMAILS).err(), Some(Unscannable));
        assert_eq!(
            mask_artifact(&[0xff, 0xd8, 0xff, 0], EMAILS).unwrap().bytes,
            [0xff, 0xd8, 0xff, 0]
        );
        assert_eq!(
            mask_artifact(&lossy, RedactionConfig::disabled())
                .unwrap()
                .bytes,
            lossy
        );
        assert!(Unscannable.to_string().contains("secret"));
    }

    #[test]
    fn tells_text_media_types_from_binary_ones() {
        assert!(is_text_media(Some("text/plain; charset=utf-8")));
        assert!(is_text_media(Some("application/vnd.api+json")));
        assert!(!is_text_media(Some("image/png")));
        assert!(!is_text_media(None));
    }
}
