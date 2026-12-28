use std::fs;

use crate::{MAX_ATTEMPTS, OfflineQueue};

#[test]
fn activity_reports_what_waits_and_when_the_queue_last_moved() {
    let temp = tempfile::tempdir().unwrap();
    let queue = OfflineQueue::open(&temp.path().join("queue.sqlite3")).unwrap();
    let empty = queue.activity().unwrap();
    assert_eq!(empty.waiting, 0);
    assert_eq!(empty.oldest_waiting_at, None);
    assert_eq!(empty.last_synced_at, None);

    let first = temp.path().join("a.jsonl");
    let second = temp.path().join("b.jsonl");
    let third = temp.path().join("c.jsonl");
    fs::write(&first, "one").unwrap();
    fs::write(&second, "two").unwrap();
    fs::write(&third, "three").unwrap();
    let synced = queue.enqueue("claude-code", &first).unwrap();
    queue.enqueue("claude-code", &second).unwrap();
    let abandoned = queue.enqueue("claude-code", &third).unwrap();
    queue
        .mark_synced(&synced.sha256, &synced.source_path)
        .unwrap();
    for _ in 0..MAX_ATTEMPTS {
        queue
            .mark_retry(&abandoned.sha256, &abandoned.source_path, "refused")
            .unwrap();
    }

    let activity = queue.activity().unwrap();
    assert_eq!(activity.waiting, 1, "an abandoned artifact is not waiting");
    assert!(activity.oldest_waiting_at.is_some());
    assert!(activity.last_synced_at.is_some());
}

#[test]
fn a_synced_revision_drops_the_older_ones_that_failed() {
    let temp = tempfile::tempdir().unwrap();
    let queue = OfflineQueue::open(&temp.path().join("queue.sqlite3")).unwrap();
    let file = temp.path().join("growing.jsonl");
    let other = temp.path().join("other.jsonl");
    fs::write(&other, "unrelated").unwrap();
    let unrelated = queue.enqueue("claude-code", &other).unwrap();
    queue
        .mark_retry(&unrelated.sha256, &unrelated.source_path, "offline")
        .unwrap();

    fs::write(&file, "turn one\n").unwrap();
    let old = queue.enqueue("claude-code", &file).unwrap();
    queue
        .mark_retry(&old.sha256, &old.source_path, "offline")
        .unwrap();
    std::thread::sleep(std::time::Duration::from_millis(5));
    fs::write(&file, "turn one\nturn two\n").unwrap();
    let new = queue.enqueue("claude-code", &file).unwrap();
    assert_ne!(old.sha256, new.sha256);

    queue.mark_synced(&new.sha256, &new.source_path).unwrap();

    assert!(queue.get(&old.sha256, &old.source_path).unwrap().is_none());
    let counts = queue.counts().unwrap();
    assert_eq!(counts.synced, 1);
    assert_eq!(counts.retry, 1, "another file's failure stays queued");
    assert_eq!(queue.drop_superseded(None).unwrap(), 0);
}
