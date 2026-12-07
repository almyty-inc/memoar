//! Which archive this computer uses: the hosted one unless a person chooses
//! their own, which they can name the way they would in a browser.

use std::ffi::OsString;

use memoar_cli::probe_archive;

use crate::capture::archive_url;
use crate::setup::said;

/// The hosted archive, which `memoar login` also uses when none is named.
pub const HOSTED_ENDPOINT: &str = "https://api.memoar.dev/v1";
/// The variable the CLI reads for `--endpoint`.
pub const ENDPOINT_VAR: &str = "MEMOAR_ENDPOINT";

/// Where the sign-in screen starts: `MEMOAR_ENDPOINT` when set, as `memoar
/// login` does, else the archive this computer used last, else the hosted
/// one.
#[must_use]
pub fn starting_endpoint(
    lookup: &dyn Fn(&str) -> Option<OsString>,
    last: Option<String>,
) -> String {
    lookup(ENDPOINT_VAR)
        .and_then(|value| value.into_string().ok())
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .or(last)
        .unwrap_or_else(|| HOSTED_ENDPOINT.to_owned())
}

/// Whether `endpoint` is the hosted archive.
#[must_use]
pub fn is_hosted(endpoint: &str) -> bool {
    endpoint.trim().trim_end_matches('/') == HOSTED_ENDPOINT
}

/// The server as a person names it: `memoar.dev`, or the host of their own.
#[must_use]
pub fn server_name(endpoint: &str) -> String {
    if is_hosted(endpoint) {
        return "memoar.dev".to_owned();
    }
    let origin = archive_url(endpoint);
    origin
        .split_once("://")
        .map_or(origin.as_str(), |(_, host)| host)
        .to_owned()
}

/// Whether an address can be signed in to as typed, or has to be looked up
/// first: a bare host, or one without its `/v1`.
#[must_use]
pub fn needs_lookup(typed: &str) -> bool {
    let typed = typed.trim().trim_end_matches('/');
    !((typed.starts_with("http://") || typed.starts_with("https://")) && typed.ends_with("/v1"))
}

/// An archive that answered a check.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Found {
    pub endpoint: String,
    pub version: String,
}

impl Found {
    #[must_use]
    pub fn words(&self) -> String {
        format!(
            "Found a memoar archive, version {}, at {}.",
            self.version, self.endpoint
        )
    }
}

/// Asks the server what it is.
///
/// # Errors
/// When nothing at that address answers as a memoar archive.
pub fn check(typed: &str) -> Result<Found, String> {
    probe_archive(typed)
        .map(|probe| Found {
            endpoint: probe.endpoint,
            version: probe.contract_version,
        })
        .map_err(|error| said(&error))
}

/// The endpoint to sign in to for what was typed: as it is when complete,
/// else what the server says it is.
///
/// # Errors
/// When the address is incomplete and no archive answers there.
pub fn resolve(typed: &str) -> Result<String, String> {
    if needs_lookup(typed) {
        check(typed).map(|found| found.endpoint)
    } else {
        Ok(typed.trim().trim_end_matches('/').to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capture::web_app_url;

    #[test]
    fn the_variable_wins_then_the_last_archive_then_the_hosted_one() {
        let set = |name: &str| (name == ENDPOINT_VAR).then(|| OsString::from(" https://own/v1 "));
        let unset = |_: &str| None;
        let last = Some("https://last/v1".to_owned());
        assert_eq!(starting_endpoint(&set, last.clone()), "https://own/v1");
        assert_eq!(starting_endpoint(&unset, last), "https://last/v1");
        assert_eq!(starting_endpoint(&unset, None), HOSTED_ENDPOINT);
    }

    #[test]
    fn servers_are_named_as_a_person_would() {
        assert_eq!(server_name(HOSTED_ENDPOINT), "memoar.dev");
        assert_eq!(server_name("https://api.memoar.dev/v1/"), "memoar.dev");
        assert_eq!(
            server_name("https://memoar.example.com/v1"),
            "memoar.example.com"
        );
        assert_eq!(server_name("http://127.0.0.1:3000/v1"), "127.0.0.1:3000");
    }

    #[test]
    fn only_an_incomplete_address_is_looked_up() {
        assert!(!needs_lookup("https://memoar.example/v1"));
        assert!(!needs_lookup("http://127.0.0.1:1/v1/"));
        assert!(needs_lookup("memoar.example"));
        assert!(needs_lookup("https://memoar.example"));
    }

    #[test]
    fn a_complete_address_is_used_without_asking() {
        assert_eq!(
            resolve(" http://127.0.0.1:1/v1/ ").unwrap(),
            "http://127.0.0.1:1/v1"
        );
    }

    #[test]
    fn a_server_that_does_not_answer_is_said() {
        let error = resolve("http://127.0.0.1:1").unwrap_err();
        assert!(error.contains("No memoar archive answers"), "{error}");
    }

    #[test]
    fn the_web_app_belongs_to_the_server() {
        assert_eq!(web_app_url("", HOSTED_ENDPOINT), "https://app.memoar.dev");
        assert_eq!(
            web_app_url("", "https://memoar.example/v1"),
            "https://memoar.example"
        );
        assert_eq!(
            web_app_url("https://web.example/", "https://memoar.example/v1"),
            "https://web.example"
        );
    }

    #[test]
    fn a_found_archive_says_its_version() {
        let found = Found {
            endpoint: "https://m/v1".to_owned(),
            version: "0.5.2".to_owned(),
        };
        assert_eq!(
            found.words(),
            "Found a memoar archive, version 0.5.2, at https://m/v1."
        );
    }
}
