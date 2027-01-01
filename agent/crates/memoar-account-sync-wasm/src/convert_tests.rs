use std::time::Duration;

use memoar_account_sync::chatgpt::HEADERS;
use memoar_account_sync::machine::Action;
use memoar_account_sync::service::{Request, Summary};
use memoar_account_sync::state::SyncState;
use serde_json::json;

use super::*;

#[test]
fn offers_the_verified_services_with_the_desktop_ids() {
    let listed = services();
    let ids: Vec<_> = listed
        .as_array()
        .unwrap()
        .iter()
        .map(|service| service["id"].clone())
        .collect();
    assert_eq!(ids, [json!("chatgpt"), json!("claude")]);
    assert_eq!(listed[0]["source"], "chatgpt-web");
    assert_eq!(listed[1]["fileSource"], "claude-web-file");
    assert!(service("claude").is_some());
    assert!(service("gemini").is_none());
}

#[test]
fn names_the_header_kind_instead_of_the_script() {
    let fetch = request(&Request::get("https://chatgpt.com/x").with_headers(HEADERS));
    assert_eq!(fetch["headers"], "chatgpt-bearer");
    assert_eq!(fetch["method"], "GET");
    assert_eq!(
        request(&Request::get("u").with_headers("return {};"))["headers"],
        "unknown"
    );
    let post = request(&Request::post_form("u", "a=1").binary().anonymous());
    assert_eq!(post["method"], "POST");
    assert_eq!(post["body"], "a=1");
    assert_eq!(post["binary"], true);
    assert_eq!(post["anonymous"], true);
    assert_eq!(post["headers"], serde_json::Value::Null);
}

#[test]
fn hands_bytes_over_beside_the_json() {
    let summary = Summary {
        created: None,
        id: "c1".to_owned(),
        updated: "1".to_owned(),
        title: None,
    };
    let (json, bytes) = action(Action::Store {
        summary,
        bytes: b"{}".to_vec(),
    });
    assert_eq!(json["kind"], "store");
    assert_eq!(json["summary"]["id"], "c1");
    assert_eq!(bytes, b"{}");
    assert_eq!(
        action(Action::Wait(Duration::from_millis(1500))).0,
        json!({ "kind": "wait", "ms": 1500 })
    );
    assert_eq!(action(Action::Stored { id: "c".to_owned() }).0["id"], "c");
    assert_eq!(
        action(Action::Checkpoint(Box::default())).0["state"]["connected"],
        false
    );
    assert_eq!(action(Action::Done).0["kind"], "done");
    let _ = SyncState::default();
}

#[test]
fn reads_masks_limits_and_instants() {
    let config = masks(r#"{"secrets":true,"emailAddresses":false,"homePaths":true}"#).unwrap();
    assert!(config.secrets && config.home_paths && !config.email_addresses);
    assert!(masks("{}").is_err());
    let custom = limits(Some(
        r#"{"dailyCap":5,"pageCap":2,"minDelayMs":0,"maxDelayMs":10}"#,
    ));
    assert_eq!((custom.daily_cap, custom.page_cap), (5, 2));
    assert_eq!(custom.max_delay, Duration::from_millis(10));
    assert_eq!(limits(None).daily_cap, 400);
    assert_eq!(limits(Some("not json")).daily_cap, 400);
    assert_eq!(
        instant(86_400_000.0).to_rfc3339(),
        "1970-01-02T00:00:00+00:00"
    );
}
