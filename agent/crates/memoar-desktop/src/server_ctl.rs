//! The server: checking one, moving this computer to it, and the web app
//! that belongs to it.

use nsh_core::storage::Storage;

use crate::account::Credentials;
use crate::browser;
use crate::capture;
use crate::controller::{Controller, WEB_URL_KEY};
use crate::server;

impl Controller {
    /// Where "Open archive in browser" goes for a server of the person's own. Empty
    /// derives it from the server's address.
    pub(crate) fn set_web_url(self, url: &str) {
        let url = url.trim().trim_end_matches('/').to_owned();
        let _ = Storage::set_item(WEB_URL_KEY, url.clone());
        self.web_url.set(url);
    }

    /// Where "Open archive in browser" goes, `None` before this machine has a server.
    pub(crate) fn web_app(self) -> Option<String> {
        let endpoint = self.status.get().and_then(|status| status.endpoint)?;
        Some(capture::web_app_url(&self.web_url.get(), &endpoint))
    }

    pub(crate) fn open_web_app(self) {
        let Some(url) = self.web_app() else {
            return;
        };
        self.work(
            move |_| browser::open(&url),
            move |result| {
                if let Err(message) = result {
                    self.notice.set(Some(message));
                }
            },
        );
    }

    /// Asks `typed` what it is, for the sign-in screen and the Server page.
    pub(crate) fn check_server(self, typed: String) {
        let setup = self.setup;
        setup.working.set(true);
        setup.found.set(None);
        self.work(
            move |_| server::check(&typed),
            move |found| {
                setup.working.set(false);
                setup.found.set(Some(found));
            },
        );
    }

    /// Signs out of this server and in to `endpoint` through the browser.
    ///
    /// `memoar login` keeps the upload queue of the old archive aside when
    /// the archive changes, so nothing captured for one is sent to the other.
    pub(crate) fn switch_server(self, endpoint: String, web_url: String) {
        self.sign_out_then(move || {
            self.sign_in(
                endpoint,
                Credentials::Browser { open_browser: true },
                web_url,
            );
        });
    }
}
