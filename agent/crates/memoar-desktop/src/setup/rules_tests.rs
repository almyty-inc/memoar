use serde_json::json;

use super::*;

#[test]
fn reads_what_the_cli_reports() {
    let rules = rules_of(&json!({
        "sinceSetting": "90d",
        "policy": { "since": "2026-09-01T00:00:00Z", "exclude": ["/tmp/**", "**/worktrees/**"] },
        "minFreeBytes": 5_000_000_000_u64,
        "disk": { "detail": "40.0 GB free, capture keeps 5.0 GB free" }
    }));

    assert_eq!(rules.reach(), Some(1));
    assert_eq!(rules.reach_words(), "Sessions from the last 90 days.");
    assert_eq!(rules.exclude, vec!["/tmp/**", "**/worktrees/**"]);
    assert_eq!(
        rules.reserve_words(),
        "Your setting. Now 40.0 GB free, capture keeps 5.0 GB free."
    );
}

#[test]
fn nothing_set_is_the_default_window_and_reserve() {
    let rules = rules_of(&json!({ "policy": {} }));
    assert_eq!(rules.reach(), Some(0));
    assert!(rules.reach_words().starts_with("Sessions from the 30 days"));
    assert!(rules.reserve_words().starts_with("The default"));
}

#[test]
fn a_date_set_from_the_command_line_is_shown_as_it_is() {
    let rules = Rules {
        since: Some("2026-01-31".to_owned()),
        ..Rules::default()
    };
    assert_eq!(rules.reach(), None);
    assert_eq!(
        rules.reach_words(),
        "Sessions since 2026-01-31, set from the command line."
    );
}

#[test]
fn each_change_becomes_the_cli_flag() {
    let reach = args_of(&Change::Reach("all".to_owned())).unwrap();
    assert_eq!(reach.since.as_deref(), Some("all"));

    let exclude = args_of(&Change::Exclude("  /private/tmp/** ".to_owned())).unwrap();
    assert_eq!(exclude.exclude, vec!["/private/tmp/**"]);

    let keep = args_of(&Change::Keep("/tmp/**".to_owned())).unwrap();
    assert_eq!(keep.remove, vec!["/tmp/**"]);

    let reserve = args_of(&Change::Reserve("5 GB".to_owned())).unwrap();
    assert_eq!(reserve.min_free.as_deref(), Some("5GB"));
}

#[test]
fn empty_input_is_refused_before_the_cli() {
    assert!(args_of(&Change::Exclude("  ".to_owned())).is_err());
    assert!(args_of(&Change::Reserve(String::new())).is_err());
}
