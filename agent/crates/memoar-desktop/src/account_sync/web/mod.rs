//! The sign-in surface: each platform's own web view, used for two things
//! only. A small window where the person signs in to a chat service with
//! their own account, and a hidden view on the service's origin that makes
//! sync's requests in that signed-in session.
//!
//! The app's own UI stays NSH. Nothing here draws memoar's interface, and
//! nothing reads, exports or logs a cookie or a token: they stay in the web
//! view's store, one store per service, which disconnecting deletes.
//!
//! WKWebView on macOS, WebView2 on Windows, WebKitGTK 6 on Linux.

pub mod script;
pub mod store_id;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
mod macos_window;
#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
mod windows_popups;
#[cfg(target_os = "windows")]
mod windows_view;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use super::service::{Request, Response, ServiceInfo, Transport, TransportError};

/// How long one request may take, the page load included.
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);

/// One service as the web view sees it.
#[derive(Debug, Clone)]
pub struct Site {
    pub id: &'static str,
    pub name: &'static str,
    pub home: &'static str,
    pub sign_in: &'static str,
    /// Where this service's cookies and storage are kept, where the platform
    /// lets the app choose.
    pub data_dir: PathBuf,
}

impl Site {
    #[must_use]
    pub fn of(info: &'static ServiceInfo, data_dir: PathBuf) -> Self {
        Self {
            id: info.id,
            name: info.name,
            home: info.home,
            sign_in: info.sign_in,
            data_dir,
        }
    }
}

/// The platform's web views. Every method may be called from any thread.
pub trait WebHost: Send + Sync {
    /// Opens the sign-in window, or brings it forward. Returns at once.
    fn open_sign_in(&self, site: &Site);
    /// Whether the person still has the sign-in window open.
    fn sign_in_open(&self, site: &Site) -> bool;
    fn close_sign_in(&self, site: &Site);
    /// Makes one request from the hidden view. Blocks: never call it on the
    /// UI thread.
    ///
    /// # Errors
    /// When the view could not load the service's page or run the request.
    fn send(&self, site: &Site, request: &Request) -> Result<Response, TransportError>;
    /// Drops the hidden view after a pass, so it holds no memory between them.
    fn release(&self, site: &Site);
    /// Closes every view of the service and deletes its stored session.
    /// Blocks until the platform says it is gone.
    ///
    /// # Errors
    /// When the platform could not delete it.
    fn forget(&self, site: &Site) -> Result<(), String>;
}

/// A [`Transport`] over the hidden view of one service.
pub struct WebTransport {
    host: Arc<dyn WebHost>,
    site: Site,
}

impl WebTransport {
    #[must_use]
    pub fn new(host: Arc<dyn WebHost>, site: Site) -> Self {
        Self { host, site }
    }
}

impl Transport for WebTransport {
    fn send(&mut self, request: &Request) -> Result<Response, TransportError> {
        self.host.send(&self.site, request)
    }
}

impl Drop for WebTransport {
    fn drop(&mut self) {
        self.host.release(&self.site);
    }
}

/// The variable that turns the web view off (`0`), for a run that must not
/// open one: the headless UI tests.
pub const WEBVIEW_VAR: &str = "MEMOAR_ACCOUNT_SYNC_WEBVIEW";

/// The platform's web host, or `None` where there is none to use.
#[must_use]
pub fn host() -> Option<Arc<dyn WebHost>> {
    if std::env::var(WEBVIEW_VAR).as_deref() == Ok("0") {
        return None;
    }
    platform()
}

#[cfg(target_os = "macos")]
fn platform() -> Option<Arc<dyn WebHost>> {
    macos::MacHost::new().map(|host| Arc::new(host) as Arc<dyn WebHost>)
}

#[cfg(target_os = "windows")]
fn platform() -> Option<Arc<dyn WebHost>> {
    Some(Arc::new(windows::WinHost::new()))
}

#[cfg(target_os = "linux")]
fn platform() -> Option<Arc<dyn WebHost>> {
    Some(Arc::new(linux::GtkHost::new()))
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn platform() -> Option<Arc<dyn WebHost>> {
    None
}
