use memoar_daemon::{OfflineQueue, RedactionConfig};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::CommandOutput;
use crate::account::{AccountSession, validated_endpoint};
use crate::api::ApiClient;
use crate::args::LoginArgs;
use crate::config::{Config, RuntimePaths, load_config_optional, save_config};
use crate::credential::{CAPTURE_SCOPES, Credential, CredentialStore};
use crate::device_login::login_session;
use crate::error::{AppError, map_queue_error};
use crate::http_error::{SignInMethod, endpoint_host, sign_in_refused};
use crate::machine::{
    machine_exists, machine_name, patch_machine_state, validate_uuid_v7, verify_machine,
};
use crate::revoke::{MINTED_KEY_NAME, revocation_report, revoke_key};

/// Where a first login goes when nobody names an archive: the hosted one.
/// A self-hosted archive is named once, with `--endpoint` or `MEMOAR_ENDPOINT`,
/// and remembered.
const DEFAULT_ENDPOINT: &str = "https://api.memoar.dev/v1";

/// `memoar login`. `json` is `--json`: the result stays the full object, and a
/// browser sign-in is never started without `--web`.
pub(crate) fn login(
    args: &LoginArgs,
    json: bool,
    paths: &RuntimePaths,
) -> Result<CommandOutput, AppError> {
    // A config this cannot read must not stop the login that rewrites it:
    // refusing here left `login`, the one command that fixes it, broken too.
    let existing = load_config_optional(paths).ok().flatten();
    // Signing in again goes back to the archive this computer already uses, so
    // a self-hosted archive is named once and remembered.
    let endpoint = validated_endpoint(
        args.endpoint
            .as_deref()
            .or(existing.as_ref().map(|config| config.endpoint.as_str()))
            .unwrap_or(DEFAULT_ENDPOINT),
    )?;
    let endpoint = endpoint.as_str();
    // What the user handed us, or what a password buys: either way it is only
    // good enough to register the machine and mint the credential that lasts.
    let AccountSession {
        credential: account,
        email,
    } = login_session(args, json, endpoint)?;
    let api = ApiClient::new(endpoint, Some(&account));
    let kept = existing
        .as_ref()
        .map(|config| config.redaction)
        .unwrap_or_else(RedactionConfig::disabled);
    // One installation, one identity, for the life of this config directory.
    let installation_id = existing
        .as_ref()
        .map(|config| config.installation_id.trim().to_owned())
        .filter(|id| !id.is_empty())
        .unwrap_or_else(|| Uuid::now_v7().to_string());
    let Enrolment {
        machine_id,
        registered,
    } = resolve_machine(&api, args, existing.as_ref(), &installation_id).map_err(|error| {
        // The first request a `--token` is sent with. A 401 here is the token
        // being wrong, not a stored credential that stopped working.
        let signed_in_with_token =
            !args.uses_browser() && args.email.is_none() && args.token.is_some();
        if signed_in_with_token {
            sign_in_refused(endpoint, SignInMethod::Token, "login", error)
        } else {
            error
        }
    })?;
    validate_uuid_v7("machine id", &machine_id)?;
    let config = Config {
        contract_version: memoar_canonical::CONTRACT_VERSION.to_owned(),
        endpoint: endpoint.to_owned(),
        machine_id: machine_id.clone(),
        installation_id,
        // What this computer was already set to keep. A re-login used to
        // reset both: every source turned off came back on, and redaction
        // chosen with `memoar redaction` was switched off by a login run
        // without the flags. A flag can turn a mask on here, and only
        // `memoar redaction` turns one off.
        disabled_sources: existing
            .as_ref()
            .map(|config| config.disabled_sources.clone())
            .unwrap_or_default(),
        redaction: RedactionConfig {
            secrets: args.redact_secrets || kept.secrets,
            email_addresses: args.redact_email_addresses || kept.email_addresses,
            home_paths: args.redact_home_paths || kept.home_paths,
        },
        // The backfill window and project rules are kept the same way.
        capture: existing
            .as_ref()
            .map(|config| config.capture.clone())
            .unwrap_or_default(),
    };
    patch_machine_state(&api, &config, paths)?;
    // A password or a browser token gets us this far and no further: what is
    // stored is a capture-scoped key that does not expire, so no later command
    // depends on a credential with an hour to live.
    // The key a previous `login` left here, read before it is overwritten. A
    // damaged file is not a reason to refuse a login that will replace it.
    let store = paths.credential_store();
    let previous = match store.load() {
        Ok(Some(Credential::ApiKey(secret))) => Some((secret, store.key_id())),
        _ => None,
    };
    let (credential, key_id) = match &account {
        Credential::ApiKey(_) => (account.clone(), None),
        Credential::Bearer(_) => mint_capture_key(&api, &machine_name())?,
    };
    match (&credential, &key_id) {
        (Credential::ApiKey(secret), Some(id)) => store.store_minted(secret, Some(id))?,
        _ => store.store(&credential)?,
    }
    // The queue records what was uploaded, not where to. Kept across a switch
    // to another archive, it marked a thousand sessions synced that the new
    // archive never received, and the next sync uploaded only what changed.
    if let Some(previous) = existing
        .as_ref()
        .filter(|previous| !same_archive(&previous.endpoint, endpoint))
    {
        start_a_fresh_queue(paths, &previous.endpoint)?;
    }
    save_config(paths, &config)?;
    OfflineQueue::open(&paths.queue_file()).map_err(map_queue_error)?;
    // Only once the new key is safely stored, and only with the password
    // session, which is what holds `keys:write`. Every `login` used to leave
    // the key before it live on the server.
    let previous_key = previous
        .filter(|(secret, _)| Some(secret.as_str()) != Some(credential.secret()))
        .filter(|_| matches!(account, Credential::Bearer(_)))
        .map(|(secret, id)| revocation_report(revoke_key(&api, &secret, id.as_deref())));
    let data = json!({
            "initialized": true,
            "endpoint": config.endpoint,
            // Who signed in, when the archive said: a password or browser
            // sign-in says, a --token does not.
            "email": email,
            "machineId": machine_id,
            // Registering is the noteworthy outcome, not the ordinary one: a
            // re-login that quietly enrols a second machine is the bug this
            // field exists to make visible.
            "machineRegistered": registered,
            "credential": match credential { Credential::ApiKey(_) => "api-key", Credential::Bearer(_) => "access-token" },
            "redaction": config.redaction,
            // The key the last `login` stored, revoked now that this one
            // replaces it. Absent when there was none to revoke.
            "previousKey": previous_key
    });
    Ok(CommandOutput {
        command: "login".to_owned(),
        // A person gets a sentence, a program the whole record.
        data: if json {
            data
        } else {
            Value::String(summary(&data))
        },
    })
}

/// What a person reads after `memoar login`: who is signed in where, and a
/// key the archive still holds, if the last one could not be revoked.
pub(crate) fn summary(data: &Value) -> String {
    let host = endpoint_host(data["endpoint"].as_str().unwrap_or_default());
    let mut text = match data["email"].as_str() {
        Some(email) => format!("Signed in to {host} as {email}"),
        None => format!("Signed in to {host}"),
    };
    let previous = &data["previousKey"];
    if previous["revoked"] == Value::Bool(false) {
        text.push_str(&format!(
            "\nThe key the last login stored was not revoked: {}",
            previous["detail"]
                .as_str()
                .unwrap_or("the archive did not say why")
        ));
        if let Some(hint) = previous["hint"].as_str() {
            text.push_str(&format!("\nhint: {hint}"));
        }
    }
    text
}

struct Enrolment {
    machine_id: String,
    /// False when `login` reused the machine this computer already had.
    registered: bool,
}

/// Which machine this computer is, on a `login` that may not be its first.
///
/// `login` used to `POST /machines` unconditionally, so every re-login — to
/// change the endpoint, to re-authenticate, after a credential expired — minted
/// another machine. A memory document is unique on (tenant, machine, path), so
/// each extra machine duplicated every instruction file the agent captured; one
/// account reached five machine records for one laptop, and 346 documents over
/// 173 paths.
///
/// The order is deliberate. `--machine-id` is an explicit instruction and wins.
/// Otherwise the machine already named in `config.json` is reused, but only
/// after the archive confirms it still has it — which also settles the case of a
/// config pointing at a different archive, since that archive will not list an
/// id it never issued. Only a machine the archive genuinely does not have leads
/// to a fresh registration.
fn resolve_machine(
    api: &ApiClient,
    args: &LoginArgs,
    existing: Option<&Config>,
    installation_id: &str,
) -> Result<Enrolment, AppError> {
    if let Some(machine_id) = &args.machine_id {
        verify_machine(api, machine_id)?;
        return Ok(Enrolment {
            machine_id: machine_id.clone(),
            registered: false,
        });
    }
    // A config written before this field existed, or hand-edited into nonsense,
    // is not a reason to refuse to log in — it is a reason to enrol afresh.
    let stored = existing
        .map(|config| config.machine_id.trim())
        .filter(|machine_id| validate_uuid_v7("machine id", machine_id).is_ok());
    if let Some(machine_id) = stored
        && machine_exists(api, machine_id)?
    {
        return Ok(Enrolment {
            machine_id: machine_id.to_owned(),
            registered: false,
        });
    }
    // Gone from the account, or never this account's: enrol. The alternative —
    // failing and telling the operator to edit config.json — turns deleting a
    // machine in the web app into a laptop that can no longer log in.
    let machine = api.post(
        "/machines",
        &json!({
            "name": machine_name(),
            "platform": std::env::consts::OS,
            "agentVersion": env!("CARGO_PKG_VERSION"),
            "installationId": installation_id
        }),
    )?;
    Ok(Enrolment {
        machine_id: machine
            .get("id")
            .and_then(Value::as_str)
            .ok_or_else(|| AppError::network("machine registration response did not include id"))?
            .to_owned(),
        registered: true,
    })
}

/// Trades the account credential for a long-lived one scoped to capture.
///
/// This is the whole point of the change. `login` used to keep the browser
/// access token, which the server issues for one hour with no refresh, so every
/// later command was living on a credential that had usually already died —
/// `sync --watch`, whose entire job is to keep running, could not survive its
/// own first hour.
///
/// Named after the machine so a key is recognisable in the account's key list
/// and can be revoked for one laptop without touching the others.
fn mint_capture_key(
    api: &ApiClient,
    machine_name: &str,
) -> Result<(Credential, Option<String>), AppError> {
    let response = api.post(
        "/auth/api-keys",
        &json!({ "name": format!("{MINTED_KEY_NAME} · {machine_name}"), "scopes": CAPTURE_SCOPES }),
    )?;
    let secret = response
        .get("secret")
        .and_then(Value::as_str)
        .filter(|secret| !secret.is_empty())
        .ok_or_else(|| AppError::network("API key response did not include secret"))?;
    let id = response
        .pointer("/apiKey/id")
        .and_then(Value::as_str)
        .map(str::to_owned);
    Ok((Credential::classify(secret), id))
}

fn same_archive(previous: &str, next: &str) -> bool {
    previous.trim_end_matches('/') == next.trim_end_matches('/')
}

/// Moves the queue aside, so the next sync reads every session from disk again
/// and sends it to the archive this computer now signs in to. The old one is
/// kept beside it, named after the archive it belonged to.
fn start_a_fresh_queue(paths: &RuntimePaths, previous_endpoint: &str) -> Result<(), AppError> {
    let queue = paths.queue_file();
    let host: String = endpoint_host(previous_endpoint)
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' {
                c
            } else {
                '-'
            }
        })
        .collect();
    for suffix in ["", "-wal", "-shm"] {
        let mut file = queue.clone().into_os_string();
        file.push(suffix);
        let kept = paths.data_dir.join(format!("queue-{host}.sqlite3{suffix}"));
        match std::fs::rename(&file, &kept) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                return Err(AppError::local(
                    format!("could not reset the upload queue for the new archive: {error}"),
                    "Stop `memoar sync` and the background service, then run `memoar login` again.",
                ));
            }
        }
    }
    Ok(())
}
