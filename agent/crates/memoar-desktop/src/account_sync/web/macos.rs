//! WKWebView on macOS.
//!
//! AppKit and WebKit objects live on the main thread only. Every call is
//! queued to it and the views stay in a thread-local there. A caller on
//! another thread waits on a channel for the answer.
//!
//! Each service gets a persistent `WKWebsiteDataStore` of its own, made with
//! `dataStoreForIdentifier:` (macOS 14 and later). WebKit keeps such a store
//! in its own per-app location, not in a directory the app names, and
//! `removeDataStoreForIdentifier:` deletes it. The identifier is derived from
//! the service id, so it is the same on every launch.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use block2::RcBlock;
use dispatch2::DispatchQueue;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{MainThreadMarker, available};
use objc2_foundation::{NSError, NSString, NSURL, NSURLRequest, NSUUID};
use objc2_web_kit::{WKContentWorld, WKWebView, WKWebsiteDataStore};

use super::macos_window::{SignInWindow, open_window};
use super::store_id::store_uuid_text;
use super::{REQUEST_TIMEOUT, Site, WebHost, script};
use crate::account_sync::service::{Request, Response, TransportError};

/// How long a page load may take before a request gives up on it.
const LOAD_TIMEOUT: Duration = Duration::from_secs(30);
/// How long a hop to the main thread may wait.
const MAIN_TIMEOUT: Duration = Duration::from_secs(10);

pub(super) struct Entry {
    pub(super) store: Retained<WKWebsiteDataStore>,
    hidden: Option<Retained<WKWebView>>,
    pub(super) window: Option<SignInWindow>,
}

thread_local! {
    pub(super) static ENTRIES: RefCell<HashMap<&'static str, Entry>> = RefCell::new(HashMap::new());
}

pub(super) struct MacHost;

impl MacHost {
    /// `None` before macOS 14, which has no per-service store.
    pub(super) fn new() -> Option<Self> {
        available!(macos = 14.0).then_some(Self)
    }
}

/// Runs `work` on the main thread and waits for its result.
fn on_main<R: Send + 'static>(
    work: impl FnOnce(MainThreadMarker) -> R + Send + 'static,
) -> Option<R> {
    if let Some(mtm) = MainThreadMarker::new() {
        return Some(work(mtm));
    }
    let (tx, rx) = mpsc::channel();
    DispatchQueue::main().exec_async(move || {
        if let Some(mtm) = MainThreadMarker::new() {
            let _ = tx.send(work(mtm));
        }
    });
    rx.recv_timeout(MAIN_TIMEOUT).ok()
}

fn later(work: impl FnOnce(MainThreadMarker) + Send + 'static) {
    DispatchQueue::main().exec_async(move || {
        if let Some(mtm) = MainThreadMarker::new() {
            work(mtm);
        }
    });
}

fn uuid_of(id: &str) -> Retained<NSUUID> {
    // Built from text: `from_bytes` needs encoding checks turned off.
    NSUUID::from_string(&NSString::from_str(&store_uuid_text(id))).unwrap_or_else(NSUUID::nil)
}

/// The service's entry, made with its store on first use.
pub(super) fn with_entry<R>(
    mtm: MainThreadMarker,
    site: &Site,
    work: impl FnOnce(&mut Entry) -> R,
) -> R {
    ENTRIES.with(|entries| {
        let mut entries = entries.borrow_mut();
        let entry = entries.entry(site.id).or_insert_with(|| Entry {
            // SAFETY: called on the main thread, on macOS 14 or later, which
            // `MacHost::new` checked, with a non-zero identifier.
            store: unsafe { WKWebsiteDataStore::dataStoreForIdentifier(&uuid_of(site.id), mtm) },
            hidden: None,
            window: None,
        });
        work(entry)
    })
}

pub(super) fn load(view: &WKWebView, url: &str) {
    if let Some(url) = NSURL::URLWithString(&NSString::from_str(url)) {
        let request = NSURLRequest::requestWithURL(&url);
        // SAFETY: a plain navigation of a view this thread owns.
        unsafe { view.loadRequest(&request) };
    }
}

/// Opens the hidden view on the service's page, once.
fn ensure_hidden(mtm: MainThreadMarker, site: &Site) {
    with_entry(mtm, site, |entry| {
        if entry.hidden.is_none() {
            let view = super::macos_window::web_view(mtm, &entry.store, None);
            load(&view, site.home);
            entry.hidden = Some(view);
        }
    });
}

/// Whether the hidden view finished loading, and whether it has a page.
fn hidden_ready(mtm: MainThreadMarker, site: &Site) -> Option<bool> {
    with_entry(mtm, site, |entry| {
        let view = entry.hidden.as_ref()?;
        // SAFETY: reading state of a view this thread owns.
        let (loading, url) = unsafe { (view.isLoading(), view.URL()) };
        Some(!loading && url.is_some())
    })
}

fn wait_until_loaded(site: &Site) -> Result<(), TransportError> {
    let started = Instant::now();
    loop {
        let probe = site.clone();
        match on_main(move |mtm| hidden_ready(mtm, &probe)) {
            Some(Some(true)) => return Ok(()),
            Some(None) => return Err(TransportError::NotReady("the web view closed".to_owned())),
            _ if started.elapsed() > LOAD_TIMEOUT => {
                return Err(TransportError::NotReady(format!(
                    "{} did not load in time",
                    site.name
                )));
            }
            _ => std::thread::sleep(Duration::from_millis(200)),
        }
    }
}

/// Starts the request on the main thread. The answer arrives on `tx`.
fn start(mtm: MainThreadMarker, site: &Site, body: &str, tx: mpsc::Sender<Result<String, String>>) {
    let Some(view) = with_entry(mtm, site, |entry| entry.hidden.clone()) else {
        let _ = tx.send(Err("the web view closed".to_owned()));
        return;
    };
    let block = RcBlock::new(move |result: *mut AnyObject, error: *mut NSError| {
        let answer = if error.is_null() {
            // SAFETY: WebKit passes a valid object or null.
            unsafe { result.as_ref() }
                .and_then(|object| object.downcast_ref::<NSString>())
                .map(NSString::to_string)
                .ok_or_else(|| "the request script returned nothing".to_owned())
        } else {
            // SAFETY: a non-null error is a valid NSError.
            Err(unsafe { &*error }.localizedDescription().to_string())
        };
        let _ = tx.send(answer);
    });
    // The client world: the page's own scripts cannot see or replace what
    // runs here, and `fetch` there still carries the page's cookies.
    // SAFETY: `callAsyncJavaScript` with no arguments, on the main thread.
    unsafe {
        let world = WKContentWorld::defaultClientWorld(mtm);
        view.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(
            &NSString::from_str(body),
            None,
            None,
            &world,
            Some(&block),
        );
    }
}

impl WebHost for MacHost {
    fn open_sign_in(&self, site: &Site) {
        let site = site.clone();
        later(move |mtm| open_window(mtm, &site));
    }

    fn sign_in_open(&self, site: &Site) -> bool {
        let site = site.clone();
        on_main(move |mtm| with_entry(mtm, &site, |entry| entry.window.is_some())).unwrap_or(false)
    }

    fn close_sign_in(&self, site: &Site) {
        let site = site.clone();
        later(move |mtm| {
            // Taken out first: closing sends `windowWillClose:`, which looks
            // the entry up again.
            if let Some(window) = with_entry(mtm, &site, |entry| entry.window.take()) {
                window.close();
            }
        });
    }

    fn send(&self, site: &Site, request: &Request) -> Result<Response, TransportError> {
        let opened = site.clone();
        on_main(move |mtm| ensure_hidden(mtm, &opened))
            .ok_or_else(|| TransportError::NotReady("the main thread did not answer".to_owned()))?;
        wait_until_loaded(site)?;
        let (tx, rx) = mpsc::channel();
        let body = script::body(request);
        let target = site.clone();
        later(move |mtm| start(mtm, &target, &body, tx));
        match rx.recv_timeout(REQUEST_TIMEOUT) {
            Ok(Ok(returned)) => script::answer(&returned),
            Ok(Err(message)) => Err(TransportError::Script(message)),
            Err(_) => Err(TransportError::Timeout),
        }
    }

    fn release(&self, site: &Site) {
        let site = site.clone();
        later(move |mtm| {
            let hidden = with_entry(mtm, &site, |entry| entry.hidden.take());
            if let Some(view) = hidden {
                // SAFETY: stopping a view this thread owns before it goes.
                unsafe { view.stopLoading() };
            }
        });
    }

    fn forget(&self, site: &Site) -> Result<(), String> {
        let id = site.id;
        // Every view on the store goes first: WebKit refuses to delete a
        // store a view still uses.
        later(move |_| {
            let entry = ENTRIES.with(|entries| entries.borrow_mut().remove(id));
            if let Some(entry) = entry {
                if let Some(window) = entry.window {
                    window.close();
                }
                drop(entry.hidden);
                drop(entry.store);
            }
        });
        // A closed view lets go of its store a moment later, and until then
        // WebKit answers "in use". Disconnect must not leave the session
        // signed in, so the refusal is retried rather than reported.
        let mut last = Err("the web view store did not answer".to_owned());
        for attempt in 0..8 {
            if attempt > 0 {
                std::thread::sleep(Duration::from_millis(250));
            }
            last = remove_store(id);
            if last.is_ok() {
                break;
            }
        }
        last
    }
}

fn remove_store(id: &'static str) -> Result<(), String> {
    let (tx, rx) = mpsc::channel();
    later(move |mtm| {
        let block = RcBlock::new(move |error: *mut NSError| {
            let result = if error.is_null() {
                Ok(())
            } else {
                // SAFETY: a non-null error is a valid NSError.
                Err(unsafe { &*error }.localizedDescription().to_string())
            };
            let _ = tx.send(result);
        });
        // SAFETY: on the main thread, macOS 14 or later.
        unsafe {
            WKWebsiteDataStore::removeDataStoreForIdentifier_completionHandler(
                &uuid_of(id),
                &block,
                mtm,
            );
        }
    });
    rx.recv_timeout(REQUEST_TIMEOUT)
        .unwrap_or_else(|_| Err("the web view store did not answer".to_owned()))
}
