use serde_json::json;

use super::*;

fn doctor() -> Value {
    json!({
        "ok": false,
        "checks": [
            { "name": "contract_version", "ok": true, "detail": "0.5.2" },
            { "name": "api_reachable", "ok": false, "detail": "http://x/v1: connection refused" },
            { "name": "machine_registered", "ok": null, "detail": "could not be checked" },
            { "name": "brand_new_check", "ok": false, "detail": "?" }
        ]
    })
}

#[test]
fn the_checks_that_need_attention_come_first_with_a_fix() {
    let checkup = checkup_of(&doctor());
    let names: Vec<&str> = checkup.checks.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(
        names,
        [
            "api_reachable",
            "brand_new_check",
            "machine_registered",
            "contract_version"
        ]
    );

    let reach = &checkup.checks[0];
    assert_eq!(reach.title, "The archive answers");
    assert_eq!(reach.outcome.words(), "Needs attention");
    assert!(reach.fix.as_deref().unwrap().contains("server address"));

    let unknown = &checkup.checks[1];
    assert_eq!(unknown.title, "Brand new check");

    let unchecked = &checkup.checks[2];
    assert_eq!(unchecked.outcome, Outcome::NotChecked);
    assert!(unchecked.fix.is_some(), "not checked is not a pass");

    let passed = &checkup.checks[3];
    assert_eq!(passed.fix, None);
    assert_eq!(passed.outcome.words(), "Passed");
}

#[test]
fn the_summary_counts_what_needs_attention() {
    assert_eq!(checkup_of(&doctor()).summary(), "2 things need attention.");
    let fine = checkup_of(&json!({ "checks": [ { "name": "credentials", "ok": true } ] }));
    assert_eq!(fine.summary(), "Everything works.");
    let dark = checkup_of(&json!({ "checks": [ { "name": "machine_token", "ok": null } ] }));
    assert_eq!(
        dark.summary(),
        "Nothing failed, but 1 could not be checked."
    );
}
