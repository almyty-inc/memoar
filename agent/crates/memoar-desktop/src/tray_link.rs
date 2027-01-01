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
#[cfg(not(target_os = "macos"))]
use nsh_core::storage::Storage;
use nsh_core::ui::prelude::*;

use crate::controller::Controller;
use crate::tray::{self, Action, Snapshot, Tray, TrayView};

/// Other platforms keep their existing launch behaviour.
#[cfg(not(target_os = "macos"))]
const LAUNCHED_KEY: &str = "memoar.desktop.launched";
/// How long one wait for a pick lasts, so the waiting thread notices when the
/// app is gone.
const POLL: Duration = Duration::from_secs(1);

fn snapshot(ctl: Controller) -> Snapshot {
    Snapshot {
        status: ctl.status.get(),
        mode: ctl.mode(),
        can_capture: ctl.can_sync(),
        has_web_app: ctl.web_app().is_some(),
        now: ctl.now.get().max(Utc::now()),
        chat_status: chat_status(&ctl.accounts.views.get()),
    }
}

fn chat_status(
    views: &[crate::account_sync::control::ServiceView],
) -> Option<(tray::Glyph, &'static str)> {
    use crate::account_sync::control::Activity;
    use crate::account_sync::state::Health;
    if views.iter().any(|v| {
        v.state.connected
            && !v.state.paused
            && v.activity == Activity::Idle
            && matches!(v.state.health, Health::NeedsSignIn | Health::Failed { .. })
    }) {
        Some((tray::Glyph::Attention, "Check chat accounts"))
    } else if views.iter().any(|v| v.activity == Activity::Importing) {
        Some((tray::Glyph::Syncing, "Importing chats"))
    } else {
        None
    }
}

/// Starts the tray and keeps it current. Without a tray (turned off, or no
/// platform support) the window is all there is, as before.
pub(crate) fn attach(ctl: Controller) {
    // Opening the Mac app by hand should always display its window.
    #[cfg(target_os = "macos")]
    let start_hidden = std::env::args_os()
        .skip(1)
        .any(|arg| arg == crate::autostart::BACKGROUND);
    #[cfg(not(target_os = "macos"))]
    let start_hidden = {
        let launched_before = Storage::get_item(LAUNCHED_KEY).as_deref() == Some("true");
        let _ = Storage::set_item(LAUNCHED_KEY, "true".to_owned());
        launched_before
    };
    let (actions, picks) = mpsc::channel();
    let Some(tray) = tray::start(actions, start_hidden) else {
        return;
    };
    let tray: Arc<dyn Tray> = Arc::from(tray);
    draw(ctl, tray.clone());
    if start_hidden {
        reveal_when_signed_out(ctl, tray.clone());
    }
    listen(ctl, tray, picks);
}

/// Redraws the tray whenever what it shows changes.
fn draw(ctl: Controller, tray: Arc<dyn Tray>) {
    let last: Rc<RefCell<Option<TrayView>>> = Rc::default();
    effect(move || {
        let view = tray::model::view(&snapshot(ctl));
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

fn listen(ctl: Controller, tray: Arc<dyn Tray>, picks: Receiver<Action>) {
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
                Ok(Ok(action)) => act(ctl, tray.as_ref(), action),
                Ok(Err(RecvTimeoutError::Timeout)) => {}
                _ => break,
            }
        }
    });
}

fn act(ctl: Controller, tray: &dyn Tray, action: Action) {
    match action {
        Action::SyncNow => ctl.sync_all(),
        Action::TogglePause => ctl.toggle_pause(),
        Action::OpenWebApp => ctl.open_web_app(),
        Action::ShowWindow => tray.show_window(),
        Action::OpenSettings => {
            ctl.open(crate::setup_ctl::Route::Menu);
            tray.show_window();
        }
        Action::Quit => tray.quit(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::setup_ctl::Route;
    use std::sync::atomic::{AtomicBool, Ordering};

    #[derive(Default)]
    struct TestTray(AtomicBool);

    impl Tray for TestTray {
        fn update(&self, _: &TrayView) {}
        fn show_window(&self) {
            self.0.store(true, Ordering::Relaxed);
        }
        fn quit(&self) {
            panic!("unexpected quit");
        }
    }

    #[test]
    fn tray_settings_replaces_chat_accounts_and_reveals_the_window() {
        let runtime = nsh_core::ui::Runtime::default();
        let _entered = runtime.enter();
        let (owner, ()) = nsh_core::ui::reactive::create_root(|| {
            let ctl = Controller::new();
            ctl.open(Route::ChatAccounts);
            let tray = TestTray::default();
            let pick = Action::from_id(Action::OpenSettings.id()).unwrap();
            act(ctl, &tray, pick);
            assert_eq!(ctl.route.get(), Route::Menu);
            assert!(tray.0.load(Ordering::Relaxed));
        });
        owner.dispose();
    }
}
