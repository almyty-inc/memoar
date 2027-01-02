//! Sending what the queue holds during a sweep: one machine token and one
//! rate limiter for the whole sweep, and the upload hold asked again before
//! every request.

use memoar_daemon::SyncEngine;
use std::collections::HashSet;

use crate::api::ApiClient;
use crate::error::{AppError, map_sync_error};
use crate::hold::upload_hold;
use crate::machine::{
    capture_transport, issue_machine_token, machine_refusal, patch_machine_state,
};
use crate::progress::ProgressPrinter;
use crate::sync::Sweep;
use crate::sync_archive::machine_token_refusal;

pub(crate) struct Delivery {
    pub(crate) engine: SyncEngine<memoar_daemon::HttpTransport>,
    pub(crate) token: String,
    pub(crate) expires_at: Option<String>,
    pub(crate) report: memoar_daemon::SyncReport,
}

impl Sweep<'_> {
    /// Whatever is held back now: a desktop pause, a turned-off source, a
    /// paused or disconnected chat account.
    pub(crate) fn hold(&self) -> Result<memoar_daemon::Hold, AppError> {
        upload_hold(self.paths)
    }

    // Reuse the token and rate limiter for the whole sweep. On failure,
    // keep scanning offline and return the error at the normal sync boundary.
    pub(crate) fn checkpoint(
        &self,
        delivery_sources: &HashSet<String>,
        delivery: &mut Option<Result<Delivery, AppError>>,
    ) {
        if matches!(delivery, Some(Err(_)))
            || !self.has_sendable().unwrap_or(false)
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

    /// Whether anything waiting may be sent now. A held row does not start a
    /// delivery, which would ask the archive for a token for nothing.
    pub(crate) fn has_sendable(&self) -> Result<bool, AppError> {
        let hold = self.hold()?;
        if hold.all {
            return Ok(false);
        }
        self.queue
            .pending_except(1, chrono::Utc::now(), &hold.sources)
            .map(|rows| !rows.is_empty())
            .map_err(crate::error::map_queue_error)
    }

    pub(crate) fn start_delivery(&self) -> Result<Delivery, AppError> {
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
            paths,
        ))
        .with_source_filter(move || {
            upload_hold(&profile).map_err(|e| memoar_daemon::DaemonError::Transport(e.message))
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

    pub(crate) fn send_pending(&self, delivery: &mut Delivery) -> Result<(), AppError> {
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
