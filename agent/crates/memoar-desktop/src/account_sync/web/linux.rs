//! WebKitGTK 6 on Linux.
//!
//! GTK and WebKit objects live on the thread that owns the default main
//! context, which NSH's GTK backend runs. Every call is invoked there and the
//! views stay in a thread-local. A caller on another thread waits on a
//! channel.
//!
//! Each service gets a persistent `NetworkSession` whose data and cache
//! directories, and its cookie database, are in the service's own directory
//! under the app's data directory. Disconnecting drops the session and the
//! runner deletes that directory.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use webkit6::prelude::*;
use webkit6::{CookiePersistentStorage, NetworkSession, WebView, glib, gtk};

use super::{REQUEST_TIMEOUT, Site, WebHost, script};
use crate::account_sync::service::{Request, Response, TransportError};

const LOAD_TIMEOUT: Duration = Duration::from_secs(30);
const MAIN_TIMEOUT: Duration = Duration::from_secs(10);

struct SignIn {
    window: gtk::Window,
    popups: Vec<gtk::Window>,
}

struct Entry {
    session: NetworkSession,
    hidden: Option<WebView>,
    window: Option<SignIn>,
}

thread_local! {
    static ENTRIES: RefCell<HashMap<&'static str, Entry>> = RefCell::new(HashMap::new());
}

pub(super) struct GtkHost;

impl GtkHost {
    pub(super) fn new() -> Self {
        Self
    }
}

/// Runs `work` on the main context's thread and waits for its result.
fn on_main<R: Send + 'static>(work: impl FnOnce() -> R + Send + 'static) -> Option<R> {
    let (tx, rx) = mpsc::channel();
    glib::MainContext::default().invoke(move || {
        let _ = tx.send(work());
    });
    rx.recv_timeout(MAIN_TIMEOUT).ok()
}

fn later(work: impl FnOnce() + Send + 'static) {
    glib::MainContext::default().invoke(work);
}

fn path(site: &Site, leaf: &str) -> String {
    site.data_dir.join(leaf).to_string_lossy().into_owned()
}

fn with_entry<R>(site: &Site, work: impl FnOnce(&mut Entry) -> R) -> R {
    ENTRIES.with(|entries| {
        let mut entries = entries.borrow_mut();
        let entry = entries.entry(site.id).or_insert_with(|| {
            let _ = std::fs::create_dir_all(&site.data_dir);
            let session =
                NetworkSession::new(Some(&path(site, "data")), Some(&path(site, "cache")));
            if let Some(cookies) = session.cookie_manager() {
                cookies.set_persistent_storage(
                    &path(site, "cookies.sqlite"),
                    CookiePersistentStorage::Sqlite,
                );
            }
            Entry {
                session,
                hidden: None,
                window: None,
            }
        });
        work(entry)
    })
}

fn web_view(session: &NetworkSession) -> WebView {
    WebView::builder().network_session(session).build()
}

/// A popup the sign-in page opened (an identity provider's window): a view
/// related to its opener, so `window.opener` works, in a window of its own.
fn popups(view: &WebView, id: &'static str) {
    view.connect_create(move |opener, _action| {
        let child = WebView::builder().related_view(opener).build();
        let window = gtk::Window::builder()
            .title("Sign in")
            .default_width(480)
            .default_height(680)
            .child(&child)
            .build();
        let closing = window.clone();
        child.connect_close(move |_| closing.close());
        window.present();
        ENTRIES.with(|entries| {
            if let Some(sign_in) = entries
                .borrow_mut()
                .get_mut(id)
                .and_then(|e| e.window.as_mut())
            {
                sign_in.popups.push(window.clone());
            }
        });
        Some(child.upcast())
    });
}

fn open_window(site: &Site) {
    let open = with_entry(site, |entry| {
        entry.window.as_ref().map(|w| w.window.clone())
    });
    if let Some(window) = open {
        window.present();
        return;
    }
    let session = with_entry(site, |entry| entry.session.clone());
    let view = web_view(&session);
    popups(&view, site.id);
    view.load_uri(site.sign_in);
    let window = gtk::Window::builder()
        .title(format!("Sign in to {}", site.name))
        .default_width(480)
        .default_height(680)
        .child(&view)
        .build();
    let id = site.id;
    window.connect_close_request(move |closing| {
        ENTRIES.with(|entries| {
            if let Some(entry) = entries.borrow_mut().get_mut(id)
                && entry.window.as_ref().is_some_and(|w| &w.window == closing)
            {
                entry.window = None;
            }
        });
        glib::Propagation::Proceed
    });
    window.present();
    with_entry(site, |entry| {
        entry.window = Some(SignIn {
            window,
            popups: Vec::new(),
        });
    });
}

fn hidden_ready(site: &Site) -> Option<bool> {
    with_entry(site, |entry| {
        let view = entry.hidden.as_ref()?;
        Some(!view.is_loading() && view.uri().is_some())
    })
}

impl WebHost for GtkHost {
    fn open_sign_in(&self, site: &Site) {
        let site = site.clone();
        later(move || open_window(&site));
    }

    fn sign_in_open(&self, site: &Site) -> bool {
        let site = site.clone();
        on_main(move || with_entry(&site, |entry| entry.window.is_some())).unwrap_or(false)
    }

    fn close_sign_in(&self, site: &Site) {
        let site = site.clone();
        later(move || {
            if let Some(sign_in) = with_entry(&site, |entry| entry.window.take()) {
                for popup in sign_in.popups {
                    popup.close();
                }
                sign_in.window.close();
            }
        });
    }

    fn send(&self, site: &Site, request: &Request) -> Result<Response, TransportError> {
        let opened = site.clone();
        on_main(move || {
            with_entry(&opened, |entry| {
                if entry.hidden.is_none() {
                    let view = web_view(&entry.session);
                    view.load_uri(opened.home);
                    entry.hidden = Some(view);
                }
            });
        })
        .ok_or_else(|| TransportError::NotReady("the main thread did not answer".to_owned()))?;
        let started = Instant::now();
        loop {
            let probe = site.clone();
            match on_main(move || hidden_ready(&probe)) {
                Some(Some(true)) => break,
                Some(None) => {
                    return Err(TransportError::NotReady("the web view closed".to_owned()));
                }
                _ if started.elapsed() > LOAD_TIMEOUT => {
                    return Err(TransportError::NotReady(format!(
                        "{} did not load in time",
                        site.name
                    )));
                }
                _ => std::thread::sleep(Duration::from_millis(200)),
            }
        }
        let (tx, rx) = mpsc::channel();
        let body = script::body(request);
        let target = site.clone();
        later(move || {
            let Some(view) = with_entry(&target, |entry| entry.hidden.clone()) else {
                let _ = tx.send(Err("the web view closed".to_owned()));
                return;
            };
            // An isolated world: the page's own scripts cannot see or replace
            // what runs here, and `fetch` there still carries its cookies.
            view.call_async_javascript_function(
                &body,
                None,
                Some("memoar-account-sync"),
                None,
                None::<&webkit6::gio::Cancellable>,
                move |result| {
                    let _ = tx.send(
                        result
                            .map(|value| value.to_str().to_string())
                            .map_err(|error| error.to_string()),
                    );
                },
            );
        });
        match rx.recv_timeout(REQUEST_TIMEOUT) {
            Ok(Ok(returned)) => script::answer(&returned),
            Ok(Err(message)) => Err(TransportError::Script(message)),
            Err(_) => Err(TransportError::Timeout),
        }
    }

    fn release(&self, site: &Site) {
        let site = site.clone();
        later(move || {
            if let Some(view) = with_entry(&site, |entry| entry.hidden.take()) {
                view.stop_loading();
            }
        });
    }

    fn forget(&self, site: &Site) -> Result<(), String> {
        let id = site.id;
        on_main(move || {
            let entry = ENTRIES.with(|entries| entries.borrow_mut().remove(id));
            if let Some(entry) = entry {
                if let Some(sign_in) = entry.window {
                    for popup in sign_in.popups {
                        popup.close();
                    }
                    sign_in.window.close();
                }
                drop(entry.hidden);
                drop(entry.session);
            }
        })
        .ok_or_else(|| "the main thread did not answer".to_owned())
    }
}
