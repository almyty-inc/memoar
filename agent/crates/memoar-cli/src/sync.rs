use chrono::Utc;
use memoar_connectors::SOURCES;
use memoar_daemon::{
    CapturePolicy, CaptureSummary, OfflineQueue, SyncEngine, check_space, memory::MemorySync,
};
use serde_json::{Value, json};
use std::collections::HashSet;

use crate::CommandOutput;
use crate::api::ApiClient;
use crate::args::SyncArgs;
use crate::capture_policy::{Origin, disk_json, effective_policy, space_floor};
use crate::capture_step::{backfill_value, capture_step};
use crate::config::{Config, RuntimePaths, load_config, load_credential};
use crate::credential::Credential;
use crate::error::{AppError, map_queue_error, map_sync_error};
use crate::lock::acquire_sync_lock;
use crate::machine::{
    capture_transport, issue_machine_token, machine_refusal, patch_machine_state,
};
use crate::plan_report::plan;
use crate::progress::{ProgressMode, ProgressPrinter};
use crate::sync_archive::{archived_workspaces, machine_token_refusal};
use crate::watch::watch;

pub(crate) fn sync(
    args: &SyncArgs,
    json_mode: bool,
    paths: &RuntimePaths,
) -> Result<CommandOutput, AppError> {
    if args.watch && json_mode {
        return Err(AppError::usage("--watch cannot be combined with --json"));
    }
    if !coordinated_watch(args) {
        return run(args, json_mode, paths);
    }
    // A background watch hands scheduling to the running desktop. Waiting
    // outside run drops the sync lock and reloads settings on takeover.
    loop {
        while crate::lock::desktop_active(paths) {
            std::thread::sleep(std::time::Duration::from_secs(1));
        }
        match run(args, json_mode, paths) {
            Ok(_) => continue, // An unbounded watch only returns on handoff.
            Err(e) if e.code == "MEMOAR_LOCKED" && crate::lock::desktop_active(paths) => continue,
            Err(e) => return Err(e),
        }
    }
}

pub(crate) fn coordinated_watch(args: &SyncArgs) -> bool {
    args.watch && args.max_cycles == 0 && args.since.is_none() && !args.plan
}

fn run(args: &SyncArgs, json_mode: bool, paths: &RuntimePaths) -> Result<CommandOutput, AppError> {
    let config = load_config(paths)?;
    let mut enabled = enabled_sources(&config);
    let sessions_only = !args.session_sources.is_empty();
    if sessions_only {
        for id in &args.session_sources {
            if !enabled.contains(id) {
                return Err(AppError::usage(format!("Unknown or disabled source: {id}")));
            }
        }
        enabled.retain(|id| args.session_sources.contains(id));
    }
    if args.plan {
        return plan(args, json_mode, paths, &config, &enabled);
    }
    let credential = load_credential(paths)?;
    // Held until this function returns, a watch included.
    let _lock = match acquire_sync_lock(paths) {
        Err(error)
            if error.code == "MEMOAR_LOCKED"
                && !args.watch
                && !sessions_only
                && args.since.is_none()
                && crate::lock::capture_owner(paths) == Some("desktop") =>
        {
            return Ok(CommandOutput {
                command: "sync".into(),
                data: json!({"state":"alreadyRunning","captureOwner":"desktop"}),
            });
        }
        result => result?,
    };
    let floor = space_floor(&config);
    // Before anything is written: on a full disk a queue that does not exist
    // yet is not created. One that exists is opened, because uploading what
    // it holds is how its copies are given back.
    let space = check_space(&paths.data_dir, floor, 0).map_err(map_queue_error)?;
    if !space.ok && !paths.queue_file().exists() {
        return Err(AppError::disk_low(format!(
            "Capture did not start: {} has {} bytes free and capture keeps {} free.",
            space.path.display(),
            space.available_bytes,
            space.floor_bytes
        )));
    }
    let queue = OfflineQueue::open(&paths.queue_file())
        .map_err(map_queue_error)?
        .with_space_floor(floor);
    if sessions_only
        && !queue
            .matches_upload_scope(&enabled, config.redaction)
            .map_err(map_queue_error)?
    {
        return Err(AppError::usage(
            "The queue contains other sources or different masking settings. Nothing uploaded.",
        ));
    }
    let (policy, origin) = effective_policy(&config, Some(&queue), args.since.as_deref())?;
    let mode = ProgressMode::for_command(json_mode);
    let mut sweep = Sweep {
        queue: &queue,
        config: &config,
        credential: &credential,
        paths,
        enabled,
        // One sweep for the life of the command. It remembers which instruction
        // files it has already sent, and a fresh one each cycle remembers
        // nothing — which, now that a watch survives its own failures, is every
        // instruction file on the machine re-uploaded every interval for as
        // long as the laptop is on.
        memory: (!sessions_only && config.capture.sync_instructions.unwrap_or(true))
            .then(|| MemorySync::with_redaction(config.redaction)),
        policy,
        origin,
        workers: usize::from(args.workers),
        uploads_per_minute: args.uploads_per_minute,
        progress: mode,
        delivery: None,
    };
    // Desktop has already captured these account rows. They participate in
    // normal queue delivery, but are never local filesystem scan roots or
    // part of a source-scoped backfill.
    let mut delivery_sources = sweep.enabled.clone();
    if !sessions_only {
        for provider in crate::chats::Provider::ALL {
            delivery_sources.insert(format!("{}-web", provider.id()));
            delivery_sources.insert(format!("{}-web-file", provider.id()));
        }
    }
    let mut delivery = None;
    let captured = capture_step(
        &queue,
        paths,
        &config,
        &sweep.enabled,
        &sweep.policy,
        || sweep.checkpoint(&delivery_sources, &mut delivery),
    )?;
    sweep.delivery = delivery;
    // A one-off sync reports it as its error at the end. A watch keeps going,
    // so it says so now.
    if let Some(refused) = &captured.refused
        && args.watch
    {
        eprintln!("memoar: {}", refused.message);
    }

    if args.watch {
        return watch(args, &mut sweep, captured.summary);
    }
    let last = sync_pending(&mut sweep, captured.summary)?;
    crate::capture_state::record_sync(paths);
    if let (Some(hint), false) = (
        last["backfill"]["hint"].as_str(),
        mode == ProgressMode::Silent,
    ) {
        eprintln!("memoar: {hint}");
    }
    // Uploaded what was already queued, and still says capture was refused:
    // a sync that read nothing new did not do what was asked.
    if let Some(refused) = captured.refused {
        return Err(refused);
    }
    Ok(CommandOutput {
        command: "sync".to_owned(),
        data: last,
    })
}

/// What every cycle of a sync needs, assembled once.
///
/// Gathered into one value because a watch hands the same things to every
/// cycle, and because the memory sweep in particular has to be the same one
/// each time: it is what remembers which instruction files have not changed.
pub(crate) struct Sweep<'a> {
    pub(crate) queue: &'a OfflineQueue,
    pub(crate) config: &'a Config,
    pub(crate) credential: &'a Credential,
    pub(crate) paths: &'a RuntimePaths,
    pub(crate) enabled: HashSet<String>,
    pub(crate) memory: Option<MemorySync>,
    pub(crate) policy: CapturePolicy,
    pub(crate) origin: Origin,
    pub(crate) workers: usize,
    pub(crate) uploads_per_minute: u32,
    pub(crate) progress: ProgressMode,
    delivery: Option<Result<Delivery, AppError>>,
}

struct Delivery {
    engine: SyncEngine<memoar_daemon::HttpTransport>,
    token: String,
    expires_at: Option<String>,
    report: memoar_daemon::SyncReport,
}

impl Sweep<'_> {
    // Reuse the token and rate limiter for the whole sweep. On failure,
    // keep scanning offline and return the error at the normal sync boundary.
    fn checkpoint(
        &self,
        delivery_sources: &HashSet<String>,
        delivery: &mut Option<Result<Delivery, AppError>>,
    ) {
        if matches!(delivery, Some(Err(_)))
            || !self.queue.pending(1).is_ok_and(|rows| !rows.is_empty())
            || !self
                .queue
                .matches_upload_scope(delivery_sources, self.config.redaction)
                .unwrap_or(false)
        {
            return;
        }
        let current = delivery.take().unwrap_or_else(|| self.start_delivery());
        *delivery = Some(current.and_then(|mut d| {
            self.send_pending(&mut d)?;
            Ok(d)
        }));
    }

    fn start_delivery(&self) -> Result<Delivery, AppError> {
        let Self {
            config,
            credential,
            paths,
            ..
        } = *self;
        let api = ApiClient::new(&config.endpoint, Some(credential));
        patch_machine_state(&api, config, paths)
            .map_err(|error| machine_refusal(&api, &config.machine_id, error))?;
        let (token, expires_at) = issue_machine_token(&api, &config.machine_id)
            .map_err(|error| machine_refusal(&api, &config.machine_id, error))?;
        let profile = paths.clone();
        let engine = SyncEngine::new(capture_transport(
            config,
            credential,
            &token,
            expires_at.as_deref(),
        ))
        .with_source_filter(move || {
            load_config(&profile)
                .map(|config| config.blocked_sources())
                .map_err(|e| memoar_daemon::DaemonError::Transport(e.message))
        })
        .with_workers(self.workers)
        .with_upload_rate(self.uploads_per_minute)
        .with_requeue(config.redaction);
        Ok(Delivery {
            engine,
            token,
            expires_at,
            report: Default::default(),
        })
    }

    fn send_pending(&self, delivery: &mut Delivery) -> Result<(), AppError> {
        let mut printer = ProgressPrinter::new(self.progress);
        let pass = delivery.engine.drain_with_progress(
            self.queue,
            &self.config.machine_id,
            &mut |progress| printer.update(progress),
        );
        printer.finish();
        delivery
            .report
            .absorb(&pass.map_err(|error| machine_token_refusal(map_sync_error(error)))?);
        Ok(())
    }
}

pub(crate) fn enabled_sources(config: &Config) -> HashSet<String> {
    let mut enabled: HashSet<String> = SOURCES
        .iter()
        .filter(|source| config.enabled(source.id))
        .map(|source| source.id.to_owned())
        .collect();
    // An empty filter in the daemon means all legacy sources.
    if enabled.is_empty() {
        enabled.insert(String::new());
    }
    enabled
}

pub(crate) fn sync_pending(sweep: &mut Sweep, captured: CaptureSummary) -> Result<Value, AppError> {
    let Sweep {
        queue,
        config,
        credential,
        paths,
        ..
    } = *sweep;
    let early = sweep.delivery.take();
    let must_send = early.is_none() || !queue.pending(1).map_err(map_queue_error)?.is_empty();
    let mut delivery = early.unwrap_or_else(|| sweep.start_delivery())?;
    if must_send {
        sweep.send_pending(&mut delivery)?;
    }
    let Delivery {
        token,
        expires_at,
        report,
        ..
    } = delivery;
    let api = ApiClient::new(&config.endpoint, Some(credential));
    // The instruction files the agents on this machine read, for the projects
    // this account already has sessions in, with the redaction the user asked
    // for. They are not transcripts and do not go through the queue: what
    // matters is whether the text changed. The sweep is handed in rather than
    // built here so its "this file has not changed" cache survives a watch
    // cycle.
    let memory = match &mut sweep.memory {
        Some(memory) => memory.run(
            &capture_transport(config, credential, &token, expires_at.as_deref()),
            &paths.home,
            &archived_workspaces(&api, &paths.home),
            &config.machine_id,
            &Utc::now().to_rfc3339(),
        ),
        None => Default::default(),
    };
    let disk = check_space(
        &paths.data_dir,
        crate::capture_policy::space_floor(config),
        0,
    )
    .map(|check| disk_json(&check))
    .unwrap_or(Value::Null);
    // `skipped` is named, not just counted: a file redaction could not be
    // applied to stays on this machine, and you are entitled to know which.
    // `memoryRefused` is the same thing for instruction files, as a count
    // because the report the daemon returns carries only a number.
    Ok(json!({
        "captured": captured.captured,
        "skipped": captured.skipped.iter().map(|path| path.display().to_string()).collect::<Vec<_>>(),
        "memoryRefused": memory.refused,
        "backfill": backfill_value(&captured, &sweep.policy, sweep.origin),
        "sync": report,
        "memory": memory,
        "disk": disk,
    }))
}
