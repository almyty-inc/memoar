//! The native half of the engine parity check with the WebAssembly build,
//! which `packages/extension/test/wasm-parity.test.ts` runs on the same
//! fixture through JavaScript.

use std::cell::RefCell;
use std::path::PathBuf;
use std::time::Duration;

use base64::Engine as _;
use chrono::{DateTime, Utc};
use serde_json::{Value, json};

use crate::engine::{Sink, run};
use crate::files::Download;
use crate::pacing::{Clock, Jitter, Limits};
use crate::service::{Request, Response, ServiceInfo, Summary, Transport, TransportError};
use crate::state::SyncState;

struct Routes<'a> {
    routes: &'a [Value],
    sent: Vec<String>,
}

impl Transport for Routes<'_> {
    fn send(&mut self, request: &Request) -> Result<Response, TransportError> {
        self.sent.push(request.url.clone());
        let route = self
            .routes
            .iter()
            .find(|route| route["url"] == request.url.as_str());
        let Some(route) = route else {
            return Ok(Response {
                status: 404,
                body: String::new(),
                retry_after: None,
                content_type: None,
            });
        };
        Ok(Response {
            status: route["status"]
                .as_u64()
                .map_or(200, |status| u16::try_from(status).unwrap()),
            body: route["body"].as_str().unwrap_or_default().to_owned(),
            retry_after: route["retryAfter"].as_u64(),
            content_type: route["contentType"].as_str().map(str::to_owned),
        })
    }
}

struct Still {
    now: DateTime<Utc>,
    waits: RefCell<Vec<Duration>>,
}

impl Clock for Still {
    fn now(&self) -> DateTime<Utc> {
        self.now
    }
    fn sleep(&self, duration: Duration) {
        self.waits.borrow_mut().push(duration);
    }
}

#[derive(Default)]
struct Kept {
    stored: Vec<String>,
    files: Vec<(String, Option<String>, Vec<u8>)>,
}

impl Sink for Kept {
    fn store(
        &mut self,
        _service: &ServiceInfo,
        summary: &Summary,
        _bytes: &[u8],
    ) -> Result<(), String> {
        self.stored.push(summary.id.clone());
        Ok(())
    }
    fn store_file(&mut self, _service: &ServiceInfo, file: &Download<'_>) -> Result<(), String> {
        self.files.push((
            file.file.id.clone(),
            file.content_type.map(str::to_owned),
            file.bytes.to_vec(),
        ));
        Ok(())
    }
    fn checkpoint(&mut self, _state: &SyncState) {}
}

#[test]
fn the_shared_scenarios_run_as_the_fixture_says() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/pass-scenarios.json");
    let fixture: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    for scenario in fixture["scenarios"].as_array().unwrap() {
        let name = scenario["name"].as_str().unwrap();
        let service = crate::verified_services()
            .iter()
            .copied()
            .find(|service| service.info().id == scenario["service"])
            .unwrap();
        let mut state: SyncState = serde_json::from_value(scenario["state"].clone()).unwrap();
        let mut transport = Routes {
            routes: scenario["routes"].as_array().unwrap(),
            sent: Vec::new(),
        };
        let clock = Still {
            now: scenario["now"].as_str().unwrap().parse().unwrap(),
            waits: RefCell::new(Vec::new()),
        };
        let mut kept = Kept::default();
        let mut jitter = Jitter::seeded(scenario["seed"].as_u64().unwrap());
        let outcome = run(
            service,
            &mut transport,
            &mut state,
            &mut kept,
            &clock,
            Limits::default(),
            &mut jitter,
        );
        let expect = &scenario["expect"];
        assert_eq!(
            transport.sent.len() as u64,
            expect["requests"].as_u64().unwrap(),
            "{name}: requests"
        );
        assert_eq!(
            clock.waits.borrow().len() as u64,
            expect["waits"].as_u64().unwrap(),
            "{name}: waits"
        );
        assert!(
            clock
                .waits
                .borrow()
                .iter()
                .all(|wait| *wait >= Duration::from_secs(1) && *wait <= Duration::from_secs(3))
        );
        assert_eq!(json!(kept.stored), expect["stored"], "{name}: stored");
        let files: Vec<_> = kept
            .files
            .iter()
            .map(|(id, media, _)| json!([id, media]))
            .collect();
        assert_eq!(json!(files), expect["files"], "{name}: files");
        for (_, _, bytes) in &kept.files {
            assert_eq!(
                base64::engine::general_purpose::STANDARD.encode(bytes),
                "iVBORw0KGgo="
            );
        }
        assert_eq!(
            serde_json::to_value(&outcome).unwrap(),
            expect["outcome"],
            "{name}: outcome"
        );
        let saved = serde_json::to_value(&state).unwrap();
        for field in ["health", "known", "fetchedToday", "listingComplete"] {
            assert_eq!(saved[field], expect[field], "{name}: {field}");
        }
    }
}
