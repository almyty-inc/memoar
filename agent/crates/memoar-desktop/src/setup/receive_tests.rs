use std::time::Duration;

use super::*;

fn quick() -> Timing {
    Timing {
        reconnect: Duration::from_millis(20),
        idle: Duration::from_millis(20),
        retry: Duration::from_millis(20),
        long: Duration::from_secs(60),
    }
}

fn scratch(signed_in: bool) -> (tempfile::TempDir, Paths) {
    let temp = tempfile::tempdir().unwrap();
    let paths = Paths {
        config_dir: temp.path().join("config"),
        data_dir: temp.path().join("data"),
        home: temp.path().join("home"),
    };
    if signed_in {
        std::fs::create_dir_all(&paths.config_dir).unwrap();
        std::fs::write(paths.config_dir.join("config.json"), b"{}").unwrap();
        std::fs::write(paths.credentials_file(), b"{}").unwrap();
    }
    (temp, paths)
}

/// Waits up to two seconds for `receiver` to reach `want`.
fn reaches(receiver: &Receiver, want: &Receiving) -> bool {
    let until = Instant::now() + Duration::from_secs(2);
    while Instant::now() < until {
        if &receiver.state() == want {
            return true;
        }
        thread::sleep(Duration::from_millis(10));
    }
    false
}

fn held_elsewhere(_: &Paths) -> Result<(), AppError> {
    Err(AppError::locked(
        "another memoar listener (process 4242) is already running with this data directory",
    ))
}

fn unreachable(_: &Paths) -> Result<(), AppError> {
    Err(AppError::network(
        "command stream failed: connection refused",
    ))
}

fn listens(_: &Paths) -> Result<(), AppError> {
    thread::sleep(Duration::from_millis(30));
    Ok(())
}

#[test]
fn a_listener_running_elsewhere_is_named_and_left_alone() {
    let (_temp, paths) = scratch(true);
    let receiver = Receiver::new(quick(), held_elsewhere);
    receiver.set(true, &paths);

    assert!(reaches(&receiver, &Receiving::Elsewhere(Some(4242))));
    assert!(receiver.state().words().contains("process 4242"));
    receiver.set(false, &paths);
}

#[test]
fn a_computer_that_is_not_signed_in_waits() {
    let (_temp, paths) = scratch(false);
    let receiver = Receiver::new(quick(), listens);
    receiver.set(true, &paths);
    assert!(reaches(&receiver, &Receiving::SignedOut));
    receiver.set(false, &paths);
}

#[test]
fn an_archive_that_cannot_be_reached_is_retried_and_said() {
    let (_temp, paths) = scratch(true);
    let receiver = Receiver::new(quick(), unreachable);
    receiver.set(true, &paths);

    let until = Instant::now() + Duration::from_secs(2);
    while !matches!(receiver.state(), Receiving::Retrying(_)) && Instant::now() < until {
        thread::sleep(Duration::from_millis(10));
    }
    let Receiving::Retrying(why) = receiver.state() else {
        panic!("expected a retry, got {:?}", receiver.state());
    };
    assert!(why.contains("connection refused"), "{why}");
    receiver.set(false, &paths);
}

#[test]
fn turning_it_off_stops_the_thread_and_on_starts_one() {
    let (_temp, paths) = scratch(true);
    let receiver = Receiver::new(quick(), listens);
    receiver.set(true, &paths);
    assert!(reaches(&receiver, &Receiving::Listening));

    receiver.set(false, &paths);
    assert_eq!(receiver.state(), Receiving::Off);
    let until = Instant::now() + Duration::from_secs(2);
    while receiver.lock().alive && Instant::now() < until {
        thread::sleep(Duration::from_millis(10));
    }
    assert!(!receiver.lock().alive, "the thread ended");

    receiver.set(true, &paths);
    assert!(reaches(&receiver, &Receiving::Listening));
    receiver.set(false, &paths);
}

#[test]
fn the_process_id_is_read_from_the_cli_message() {
    assert_eq!(pid_in("another memoar listener (process 77) is"), Some(77));
    assert_eq!(pid_in("another memoar listener is already running"), None);
}
