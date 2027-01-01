//! What the queue offers next, and what a refusal costs the artifact that drew it.

use chrono::{DateTime, Utc};
use rusqlite::{OptionalExtension, params};
use std::time::Duration;

use crate::error::DaemonError;
use crate::queue::{OfflineQueue, QueueCounts, QueueStatus, QueuedArtifact, blob_path};

/// How many times one artifact is offered to the server before the queue stops
/// offering it.
///
/// An artifact the server will never accept — the wrong shape, past a limit the
/// ingress enforces and the agent does not — is not made acceptable by a ninth
/// try. Counting the attempts was already being done; this is the number that
/// was missing.
pub const MAX_ATTEMPTS: u32 = 8;

/// The wait after the first failure, doubled each time up to `MAX_RETRY_BACKOFF`.
const RETRY_BACKOFF: Duration = Duration::from_secs(60);

/// A ceiling on the doubling: an artifact that fails all day should still be
/// tried tomorrow morning without waiting a week for it.
const MAX_RETRY_BACKOFF: Duration = Duration::from_secs(6 * 60 * 60);

/// How long an artifact waits after its `attempts`-th failure.
fn retry_delay(attempts: u32) -> Duration {
    let doublings = attempts.saturating_sub(1).min(16);
    RETRY_BACKOFF
        .saturating_mul(1_u32 << doublings)
        .min(MAX_RETRY_BACKOFF)
}

impl OfflineQueue {
    /// A one-off backfill must never drain other sources or old unmasked snapshots.
    pub fn matches_upload_scope(
        &self,
        sources: &std::collections::HashSet<String>,
        redaction: crate::RedactionConfig,
    ) -> Result<bool, DaemonError> {
        let expected = crate::enqueue::redaction_key(redaction);
        let mut query = self.connection.prepare(
            "SELECT DISTINCT source, redaction_key FROM artifacts WHERE status != 'synced'",
        )?;
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            if !sources.contains(&row.get::<_, String>(0)?)
                || row.get::<_, Option<String>>(1)?.as_ref() != Some(&expected)
            {
                return Ok(false);
            }
        }
        Ok(true)
    }

    pub fn pending(&self, limit: usize) -> Result<Vec<QueuedArtifact>, DaemonError> {
        self.pending_at(limit, Utc::now())
    }

    /// What this pass may try, as of a given instant.
    ///
    /// Three things were missing here and they composed into one failure.
    /// `attempts` was incremented and never read, so nothing ever gave up.
    /// `mark_retry` left `queued_at` alone, so a rejected artifact kept the
    /// oldest timestamp in the table. And the order was `queued_at ASC` with a
    /// limit of 256. Two hundred and fifty-six artifacts the server would never
    /// accept therefore sat at the head of the queue forever, were re-offered
    /// in full on every single pass, and no session captured afterwards was
    /// ever looked at again.
    ///
    /// So: artifacts past the cap are done being tried, a failed artifact waits
    /// out its backoff, and what has failed least goes first — a fresh capture
    /// can never queue behind something that has already been refused.
    pub fn pending_at(
        &self,
        limit: usize,
        now: DateTime<Utc>,
    ) -> Result<Vec<QueuedArtifact>, DaemonError> {
        self.pending_except(limit, now, &Default::default())
    }

    /// Apply source preferences before LIMIT so paused rows cannot starve enabled sources.
    pub(crate) fn pending_except(
        &self,
        limit: usize,
        now: DateTime<Utc>,
        blocked: &std::collections::HashSet<String>,
    ) -> Result<Vec<QueuedArtifact>, DaemonError> {
        let mut statement = self.connection.prepare(
            "SELECT sha256, size, source, source_path, local_path, modified_at,
                    status, attempts, last_error, redacted, redaction_count, redaction_key,
                    content_type, file_name
             FROM artifacts
             WHERE status IN ('pending', 'retry')
               AND source NOT IN (SELECT value FROM json_each(?4))
               AND attempts < ?2
               AND (next_attempt_at IS NULL OR next_attempt_at <= ?3)
             ORDER BY attempts ASC, queued_at ASC
             LIMIT ?1",
        )?;
        let rows = statement.query_map(
            params![
                limit as i64,
                MAX_ATTEMPTS,
                now.to_rfc3339(),
                serde_json::json!(blocked).to_string()
            ],
            row_to_artifact,
        )?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    /// Artifacts that have used up every attempt they are going to get.
    pub fn abandoned(&self) -> Result<u64, DaemonError> {
        let value: i64 = self.connection.query_row(
            "SELECT COUNT(*) FROM artifacts
             WHERE status IN ('pending', 'retry') AND attempts >= ?1",
            [MAX_ATTEMPTS],
            |row| row.get(0),
        )?;
        Ok(value.max(0) as u64)
    }

    /// One waiting item per path, even after many offline edits. Keep the physical
    /// queue counts separate for diagnostics.
    pub fn waiting_paths(
        &self,
        blocked: &std::collections::HashSet<String>,
    ) -> Result<(u64, u64), DaemonError> {
        let (pending,retry):(i64,i64)=self.connection.query_row(
            "SELECT COUNT(*) FILTER (WHERE status='pending'), COUNT(*) FILTER (WHERE status='retry')
             FROM (SELECT status, ROW_NUMBER() OVER (PARTITION BY source,source_path ORDER BY queued_at DESC,rowid DESC) AS rev
             FROM artifacts WHERE source NOT IN (SELECT value FROM json_each(?1))) WHERE rev=1",
            [serde_json::json!(blocked).to_string()],
            |r| Ok((r.get(0)?,r.get(1)?)),
        )?;
        Ok((pending.max(0) as u64, retry.max(0) as u64))
    }

    pub fn counts(&self) -> Result<QueueCounts, DaemonError> {
        // SQLite integers are signed, and rusqlite 0.40 stopped pretending
        // otherwise. A row count cannot be negative, so the conversion is
        // stated here rather than implied by a type that never fitted.
        let count = |status: &str| -> Result<u64, rusqlite::Error> {
            let value: i64 = self.connection.query_row(
                "SELECT COUNT(*) FROM artifacts WHERE status = ?1",
                [status],
                |row| row.get(0),
            )?;
            Ok(value.max(0) as u64)
        };
        Ok(QueueCounts {
            pending: count("pending")?,
            retry: count("retry")?,
            synced: count("synced")?,
            held: count("held")?,
        })
    }

    /// How many distinct files each source has put in the queue, whatever
    /// their state, ordered by source id. The desktop app shows this per agent.
    pub fn files_by_source(&self) -> Result<Vec<(String, u64)>, DaemonError> {
        let mut statement = self.connection.prepare(
            "SELECT source, COUNT(DISTINCT source_path) FROM artifacts
             GROUP BY source ORDER BY source",
        )?;
        let rows = statement.query_map([], |row| {
            let count: i64 = row.get(1)?;
            Ok((row.get::<_, String>(0)?, count.max(0) as u64))
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    /// Only the latest queued revision counts, including while its upload is pending.
    pub fn uploaded_paths(
        &self,
        source: &str,
    ) -> Result<std::collections::HashSet<String>, DaemonError> {
        let mut query = self.connection.prepare(
            "SELECT source_path FROM (
               SELECT source_path, status, ROW_NUMBER() OVER (
                 PARTITION BY source_path ORDER BY queued_at DESC, rowid DESC
               ) AS revision FROM artifacts WHERE source = ?1
             ) WHERE revision = 1 AND status = 'synced'",
        )?;
        let rows = query.query_map([source], |row| row.get::<_, String>(0))?;
        rows.collect::<Result<_, _>>().map_err(Into::into)
    }

    /// Identified by the whole primary key, never by the hash alone.
    ///
    /// The same bytes reached from two places are two rows — the archive wants
    /// both source paths, because where a transcript was found is part of what
    /// it is. Keying on `sha256` alone marked every one of those rows synced
    /// off the back of one upload, and the provenance of the others was never
    /// sent at all.
    pub fn mark_synced(&self, sha256: &str, source_path: &str) -> Result<(), DaemonError> {
        self.connection.execute(
            "UPDATE artifacts SET status = 'synced', synced_at = ?3, last_error = NULL
             WHERE sha256 = ?1 AND source_path = ?2",
            params![sha256, source_path, Utc::now().to_rfc3339()],
        )?;
        self.drop_superseded(Some(source_path))?;
        Ok(())
    }

    /// Removes revisions of a file that a later revision has already carried
    /// to the archive.
    ///
    /// A transcript that grows is queued again on every change. When an older
    /// revision failed, for example during a network outage, it stayed in
    /// `pending` or `retry` after a newer one was synced. It was counted as
    /// waiting for ever, and its blob, often a hundred megabytes or more, was
    /// never pruned. The newer revision holds the file as it is now, so the
    /// older one has nothing left to deliver. Held rows stay, because a hold
    /// is a decision someone made.
    pub fn drop_superseded(&self, source_path: Option<&str>) -> Result<u64, DaemonError> {
        let removed = self.connection.execute(
            "DELETE FROM artifacts
             WHERE status IN ('pending', 'retry')
               AND (?1 IS NULL OR source_path = ?1)
               AND EXISTS (
                 SELECT 1 FROM artifacts AS newer
                 WHERE newer.source_path = artifacts.source_path
                   AND newer.status = 'synced'
                   AND newer.queued_at > artifacts.queued_at
               )",
            params![source_path],
        )?;
        Ok(removed as u64)
    }

    pub fn mark_retry(
        &self,
        sha256: &str,
        source_path: &str,
        message: &str,
    ) -> Result<(), DaemonError> {
        let previous: i64 = self
            .connection
            .query_row(
                "SELECT attempts FROM artifacts WHERE sha256 = ?1 AND source_path = ?2",
                params![sha256, source_path],
                |row| row.get(0),
            )
            .optional()?
            .unwrap_or(0);
        let attempts = (previous.max(0) as u32).saturating_add(1);
        let delay = chrono::Duration::from_std(retry_delay(attempts))
            .unwrap_or_else(|_| chrono::Duration::zero());
        self.connection.execute(
            "UPDATE artifacts
             SET status = 'retry', attempts = ?3, last_error = ?4, next_attempt_at = ?5
             WHERE sha256 = ?1 AND source_path = ?2",
            params![
                sha256,
                source_path,
                attempts,
                message,
                (Utc::now() + delay).to_rfc3339()
            ],
        )?;
        Ok(())
    }

    /// Records why these artifacts were not sent, without charging them for it.
    ///
    /// For a failure of the whole pass: the archive unreachable, refusing the
    /// machine's credential, or overloaded. None of that is the artifact's
    /// doing, and charging it an attempt is how a laptop offline for an
    /// afternoon used to abandon everything it had captured that morning.
    /// The artifact stays eligible for the very next pass.
    pub(crate) fn mark_deferred(
        &self,
        artifacts: &[QueuedArtifact],
        message: &str,
    ) -> Result<(), DaemonError> {
        for artifact in artifacts {
            self.connection.execute(
                "UPDATE artifacts SET status = 'retry', last_error = ?3
                 WHERE sha256 = ?1 AND source_path = ?2 AND status <> 'synced'",
                params![artifact.sha256, artifact.source_path, message],
            )?;
        }
        Ok(())
    }

    pub(crate) fn mark_retry_all(
        &self,
        artifacts: &[QueuedArtifact],
        message: &str,
    ) -> Result<(), DaemonError> {
        for artifact in artifacts {
            self.mark_retry(&artifact.sha256, &artifact.source_path, message)?;
        }
        Ok(())
    }

    pub fn integrity_check(&self) -> Result<bool, DaemonError> {
        let result: String = self
            .connection
            .query_row("PRAGMA integrity_check", [], |row| row.get(0))?;
        Ok(result == "ok")
    }

    pub(crate) fn get(
        &self,
        sha256: &str,
        source_path: &str,
    ) -> Result<Option<QueuedArtifact>, DaemonError> {
        self.connection
            .query_row(
                "SELECT sha256, size, source, source_path, local_path, modified_at,
                        status, attempts, last_error, redacted, redaction_count, redaction_key,
                        content_type, file_name
                 FROM artifacts WHERE sha256 = ?1 AND source_path = ?2",
                params![sha256, source_path],
                row_to_artifact,
            )
            .optional()
            .map_err(Into::into)
    }
}

fn row_to_artifact(row: &rusqlite::Row<'_>) -> rusqlite::Result<QueuedArtifact> {
    let status: String = row.get(6)?;
    let masks = row.get::<_, Option<String>>(11)?.unwrap_or_default();
    Ok(QueuedArtifact {
        sha256: row.get(0)?,
        size: row.get::<_, i64>(1)?.max(0) as u64,
        source: row.get(2)?,
        source_path: row.get(3)?,
        local_path: blob_path(row.get::<_, String>(4)?),
        modified_at: row.get(5)?,
        status: QueueStatus::parse(&status),
        attempts: row.get(7)?,
        last_error: row.get(8)?,
        redacted: row.get(9)?,
        redaction_count: row.get(10)?,
        path_masks: crate::RedactionConfig {
            secrets: masks.contains("s1"),
            email_addresses: masks.contains("e1"),
            home_paths: masks.contains("h1"),
        },
        content_type: row.get(12)?,
        file_name: row.get(13)?,
    })
}
