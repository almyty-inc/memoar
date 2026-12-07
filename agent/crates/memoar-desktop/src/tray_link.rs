//! Ties the tray to the window's controller: the tray draws what the
//! controller's signals say, and its menu calls the controller's actions.
//!
//! Runs on the engine thread, like the window. The tray's picks arrive on a
//! channel, read on a blocking thread and handled back here.

use std::cell::RefCell;
use std::rc::Rc;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use chrono::Utc;
use nsh_core::storage::Storage;
use nsh_core::ui::prelude::*;

use crate::autostart;
use crate::controller::Controller;
use crate::tray::{self, Action, Login, Snapshot, Tray, TrayView};

/// Set after the first launch. Later launches start in the tray.
const LAUNCHED_KEY: &str = "memoar.desktop.launched";
/// How long one wait for a pick lasts, so the waiting thread notices when the
/// app is gone.
const POLL: Duration = Duration::from_secs(1);

fn snapshot(ctl: Controller, login: Login) -> Snapshot {
    Snapshot {
        status: ctl.status.get(),
        mode: ctl.mode(),
        can_capture: ctl.can_capture(),
        has_web_app: ctl.web_app().is_some(),
        now: ctl.now.get().max(Utc::now()),
        login,
        accounts: ctl.accounts.lines(),
    }
}

fn login_of(on: bool) -> Login {
    if on { Login::On } else { Login::Off }
}

/// Starts the tray and keeps it current. Without a tray (turned off, or no
/// platform support) the window is all there is, as before.
pub(crate) fn attach(ctl: Controller) {
    let launched_before = Storage::get_item(LAUNCHED_KEY).as_deref() == Some("true");
    let _ = Storage::set_item(LAUNCHED_KEY, "true".to_owned());
    let (actions, picks) = mpsc::channel();
    let Some(tray) = tray::start(actions, launched_before) else {
        return;
    };
    let tray: Arc<dyn Tray> = Arc::from(tray);
    let login = signal(Login::Unknown);
    spawn(async move {
        if let Ok(Ok(on)) = blocking(autostart::enabled).await {
            login.set(login_of(on));
        }
    });
    draw(ctl, login, tray.clone());
    if launched_before {
        reveal_when_signed_out(ctl, tray.clone());
    }
    listen(ctl, login, tray, picks);
}

/// Redraws the tray whenever what it shows changes.
fn draw(ctl: Controller, login: Signal<Login>, tray: Arc<dyn Tray>) {
    let last: Rc<RefCell<Option<TrayView>>> = Rc::default();
    effect(move || {
        let view = tray::model::view(&snapshot(ctl, login.get()));
        let mut last = last.borrow_mut();
        if last.as_ref() != Some(&view) {
            tray.update(&view);
            *last = Some(view);
        }
    });
}

/// A launch that started in the tray shows the window after all when the
/// machine turns out to be signed out: there is nothing to sync until then.
fn reveal_when_signed_out(ctl: Controller, tray: Arc<dyn Tray>) {
    let done = Rc::new(std::cell::Cell::new(false));
    effect(move || {
        if done.get() {
            return;
        }
        if let Some(status) = ctl.status.get() {
            done.set(true);
            if !status.signed_in {
                tray.show_window();
            }
        }
    });
}

fn listen(ctl: Controller, login: Signal<Login>, tray: Arc<dyn Tray>, picks: Receiver<Action>) {
    let picks = Arc::new(Mutex::new(picks));
    spawn(async move {
        loop {
            let picks = picks.clone();
            let next = blocking(move || {
                picks
                    .lock()
                    .map_err(|_| RecvTimeoutError::Disconnected)?
                    .recv_timeout(POLL)
            })
            .await;
            match next {
                Ok(Ok(action)) => act(ctl, login, tray.as_ref(), action),
                Ok(Err(RecvTimeoutError::Timeout)) => {}
                _ => break,
            }
        }
    });
}

fn act(ctl: Controller, login: Signal<Login>, tray: &dyn Tray, action: Action) {
    match action {
        Action::SyncNow => ctl.capture(),
        Action::TogglePause => ctl.toggle_pause(),
        Action::OpenWebApp => ctl.open_web_app(),
        Action::ShowWindow => tray.show_window(),
        Action::OpenSettings => {
            ctl.open(crate::setup_ctl::Route::Menu);
            tray.show_window();
        }
        Action::Quit => tray.quit(),
        Action::ToggleStartAtLogin => {
            let want = login.get() != Login::On;
            spawn(async move {
                match blocking(move || autostart::set(want)).await {
                    Ok(Ok(on)) => login.set(login_of(on)),
                    Ok(Err(message)) => ctl.notice.set(Some(message)),
                    Err(error) => ctl.notice.set(Some(error.to_string())),
                }
            });
        }
    }
}
