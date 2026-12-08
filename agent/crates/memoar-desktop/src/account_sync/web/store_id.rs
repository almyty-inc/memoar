//! The identifier of a service's web view store on macOS, where WebKit names
//! a persistent store by UUID (`dataStoreForIdentifier:`). Derived from the
//! service id, so every launch opens the same store and disconnecting deletes
//! the right one.

/// Two FNV-1a hashes of the id, marked as a version 8 (custom) UUID.
#[must_use]
pub fn store_uuid(id: &str) -> [u8; 16] {
    let fnv = |seed: u64| {
        id.bytes().fold(seed, |hash, byte| {
            (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
        })
    };
    let mut bytes = [0_u8; 16];
    bytes[..8].copy_from_slice(&fnv(0xcbf2_9ce4_8422_2325).to_be_bytes());
    bytes[8..].copy_from_slice(&fnv(0x6d65_6d6f_6172_0001).to_be_bytes());
    bytes[6] = (bytes[6] & 0x0f) | 0x80;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    bytes
}

/// The UUID in its text form, `8-4-4-4-12` hex digits.
#[must_use]
pub fn store_uuid_text(id: &str) -> String {
    let hex: String = store_uuid(id)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_service_has_its_own_stable_store() {
        assert_eq!(store_uuid("chatgpt"), store_uuid("chatgpt"));
        assert_ne!(store_uuid("chatgpt"), store_uuid("claude"));
        assert_eq!(store_uuid("claude")[6] >> 4, 8);
        assert_ne!(store_uuid("chatgpt"), [0; 16]);
        let text = store_uuid_text("claude");
        assert_eq!(text.len(), 36);
        assert_eq!(text.matches('-').count(), 4);
    }
}
