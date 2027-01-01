//! The capture agent's half of the masking parity check with the browser
//! extension, which runs the same fixture in
//! `packages/extension/test/masking-golden.test.ts`.

use std::path::PathBuf;

use serde_json::Value;

use crate::redaction::{RedactionConfig, redact_bytes};

#[test]
fn the_extension_and_the_agent_mask_the_golden_cases_alike() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/masking-golden.json");
    let fixture: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let on = |switch: &str| {
            case["masks"]
                .as_array()
                .unwrap()
                .iter()
                .any(|value| value == switch)
        };
        let config = RedactionConfig {
            secrets: on("secrets"),
            email_addresses: on("emailAddresses"),
            home_paths: on("homePaths"),
        };
        let redacted = redact_bytes(case["text"].as_str().unwrap().as_bytes(), config);
        assert_eq!(
            String::from_utf8(redacted.bytes).unwrap(),
            case["masked"].as_str().unwrap(),
            "{name}"
        );
        assert_eq!(
            u64::from(redacted.replacements),
            case["count"].as_u64().unwrap(),
            "{name}: count"
        );
    }
}
