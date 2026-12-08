//! WebView2 on Windows.
//!
//! WebView2 wants a single-threaded COM apartment with a message loop. NSH's
//! window has its own UI thread, so account sync runs one more, as the tray
//! does: a thread that owns every view and runs the jobs other threads send
//! it. A job is woken with a thread message. Callers wait on a channel.
//!
//! Each service has its own WebView2 environment whose user data folder,
//! cookies included, is the service's directory under the app's data
//! directory. Disconnecting closes its views and deletes that folder.

use std::sync::Mutex;
use std::sync::mpsc::{self, Receiver, Sender};
use std::time::{Duration, Instant};

use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
use windows::Win32::Foundation::{LPARAM, WPARAM};
use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, GetMessageW, MSG, PostThreadMessageW, TranslateMessage, WM_APP,
};
use windows::core::HSTRING;

use super::windows_popups::allow_popups;
use super::windows_view::{ENTRIES, register, view};
use super::{REQUEST_TIMEOUT, Site, WebHost, script};
use crate::account_sync::service::{Request, Response, TransportError};

const LOAD_TIMEOUT: Duration = Duration::from_secs(30);
const JOB_TIMEOUT: Duration = Duration::from_secs(30);

type Job = Box<dyn FnOnce() + Send>;

pub(super) struct WinHost {
    jobs: Mutex<Sender<Job>>,
    thread: u32,
}

fn run(jobs: Receiver<Job>, ready: Sender<u32>) {
    // SAFETY: this thread's apartment, made once before any WebView2 call.
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let _ = ready.send(GetCurrentThreadId());
    }
    register();
    let mut msg = MSG::default();
    // SAFETY: this thread's own message loop.
    unsafe {
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            if msg.message == WM_APP && msg.hwnd.is_invalid() {
                // A job may pump messages while it waits on WebView2, and
                // that pump can take the next wake-up. Draining here until
                // the queue is empty runs those jobs too.
                while let Ok(job) = jobs.try_recv() {
                    job();
                }
                continue;
            }
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}

impl WinHost {
    pub(super) fn new() -> Self {
        let (tx, rx) = mpsc::channel();
        let (ready, thread) = mpsc::channel();
        std::thread::Builder::new()
            .name("memoar-account-sync".to_owned())
            .spawn(move || run(rx, ready))
            .ok();
        Self {
            jobs: Mutex::new(tx),
            thread: thread.recv_timeout(JOB_TIMEOUT).unwrap_or(0),
        }
    }

    fn post(&self, job: Job) {
        if let Ok(jobs) = self.jobs.lock() {
            let _ = jobs.send(job);
        }
        // SAFETY: a thread message to the account-sync UI thread.
        unsafe {
            let _ = PostThreadMessageW(self.thread, WM_APP, WPARAM(0), LPARAM(0));
        }
    }

    fn call<R: Send + 'static>(&self, work: impl FnOnce() -> R + Send + 'static) -> Option<R> {
        let (tx, rx) = mpsc::channel();
        self.post(Box::new(move || {
            let _ = tx.send(work());
        }));
        rx.recv_timeout(JOB_TIMEOUT).ok()
    }
}

fn hidden_ready(id: &'static str) -> Option<bool> {
    ENTRIES.with(|entries| {
        entries
            .borrow()
            .get(id)?
            .hidden
            .as_ref()
            .map(|view| view.loaded.get())
    })
}

/// The string a `Runtime.evaluate` answer holds.
fn evaluated(json: &str) -> Result<String, String> {
    let value: serde_json::Value = serde_json::from_str(json).map_err(|e| e.to_string())?;
    if value.get("exceptionDetails").is_some() {
        return Err("the request script threw".to_owned());
    }
    value["result"]["value"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| "the request script returned nothing".to_owned())
}

impl WebHost for WinHost {
    fn open_sign_in(&self, site: &Site) {
        let site = site.clone();
        self.post(Box::new(move || {
            let open = ENTRIES.with(|entries| {
                entries
                    .borrow()
                    .get(site.id)
                    .is_some_and(|e| e.window.is_some())
            });
            if open {
                return;
            }
            if let Ok(window) = view(
                &site,
                &format!("Sign in to {}", site.name),
                Some(site.sign_in),
                true,
            ) {
                allow_popups(&site, &window.webview);
                ENTRIES.with(|entries| {
                    entries.borrow_mut().entry(site.id).or_default().window = Some(window)
                });
            }
        }));
    }

    fn sign_in_open(&self, site: &Site) -> bool {
        let id = site.id;
        self.call(move || {
            ENTRIES.with(|entries| entries.borrow().get(id).is_some_and(|e| e.window.is_some()))
        })
        .unwrap_or(false)
    }

    fn close_sign_in(&self, site: &Site) {
        let id = site.id;
        self.post(Box::new(move || {
            let views = ENTRIES.with(|entries| {
                let mut entries = entries.borrow_mut();
                let entry = entries.get_mut(id)?;
                let mut views: Vec<_> = entry.window.take().into_iter().collect();
                views.append(&mut entry.popups);
                Some(views)
            });
            for view in views.unwrap_or_default() {
                view.close();
            }
        }));
    }

    fn send(&self, site: &Site, request: &Request) -> Result<Response, TransportError> {
        let opened = site.clone();
        self.call(move || {
            let has = ENTRIES.with(|entries| {
                entries
                    .borrow()
                    .get(opened.id)
                    .is_some_and(|e| e.hidden.is_some())
            });
            if has {
                return Ok(());
            }
            let hidden = view(&opened, opened.name, Some(opened.home), false)?;
            ENTRIES.with(|entries| {
                entries.borrow_mut().entry(opened.id).or_default().hidden = Some(hidden)
            });
            Ok(())
        })
        .ok_or(TransportError::Timeout)?
        .map_err(TransportError::NotReady)?;
        let started = Instant::now();
        let id = site.id;
        loop {
            match self.call(move || hidden_ready(id)) {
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
        let parameters = serde_json::json!({
            "expression": script::expression(request),
            "awaitPromise": true,
            "returnByValue": true,
        })
        .to_string();
        self.post(Box::new(move || {
            let webview = ENTRIES.with(|entries| {
                entries
                    .borrow()
                    .get(id)?
                    .hidden
                    .as_ref()
                    .map(|v| v.webview.clone())
            });
            let Some(webview) = webview else {
                let _ = tx.send(Err("the web view closed".to_owned()));
                return;
            };
            let answer = tx.clone();
            let handler =
                CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |error, json| {
                    let _ = answer.send(
                        error
                            .map_err(|e| e.to_string())
                            .and_then(|()| evaluated(&json)),
                    );
                    Ok(())
                }));
            // SAFETY: a DevTools call on this thread's view with a handler
            // WebView2 keeps until it completes.
            let started = unsafe {
                webview.CallDevToolsProtocolMethod(
                    &HSTRING::from("Runtime.evaluate"),
                    &HSTRING::from(parameters),
                    &handler,
                )
            };
            if let Err(error) = started {
                let _ = tx.send(Err(error.to_string()));
            }
        }));
        match rx.recv_timeout(REQUEST_TIMEOUT) {
            Ok(Ok(returned)) => script::answer(&returned),
            Ok(Err(message)) => Err(TransportError::Script(message)),
            Err(_) => Err(TransportError::Timeout),
        }
    }

    fn release(&self, site: &Site) {
        let id = site.id;
        self.post(Box::new(move || {
            let hidden = ENTRIES.with(|entries| entries.borrow_mut().get_mut(id)?.hidden.take());
            if let Some(view) = hidden {
                view.close();
            }
        }));
    }

    fn forget(&self, site: &Site) -> Result<(), String> {
        let id = site.id;
        self.call(move || {
            let entry = ENTRIES.with(|entries| entries.borrow_mut().remove(id));
            if let Some(entry) = entry {
                let views = entry
                    .hidden
                    .into_iter()
                    .chain(entry.window)
                    .chain(entry.popups);
                for view in views {
                    view.close();
                }
            }
        })
        .ok_or_else(|| "the web view thread did not answer".to_owned())?;
        // The browser process lets go of the folder a moment after its last
        // view closes. The runner deletes it, so wait until it can.
        let started = Instant::now();
        while site.data_dir.exists() && started.elapsed() < Duration::from_secs(10) {
            if std::fs::remove_dir_all(&site.data_dir).is_ok() {
                break;
            }
            std::thread::sleep(Duration::from_millis(250));
        }
        Ok(())
    }
}
