//! Popups on Windows: a work or school sign-in (Microsoft Entra, Google)
//! often opens its identity provider in a new window. Each gets a WebView2
//! view of its own in the service's environment, handed to the page as the
//! window it asked for, and closes when the page closes it.

use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2;
use webview2_com::{NewWindowRequestedEventHandler, WindowCloseRequestedEventHandler};
use windows::Win32::Foundation::{LPARAM, WPARAM};
use windows::Win32::UI::WindowsAndMessaging::{PostMessageW, WM_CLOSE};

use super::Site;
use super::windows_view::{ENTRIES, view};

pub(super) fn allow_popups(site: &Site, opener: &ICoreWebView2) {
    let id = site.id;
    let site = site.clone();
    let mut token = 0;
    let handler = NewWindowRequestedEventHandler::create(Box::new(move |_, args| {
        let Some(args) = args else { return Ok(()) };
        // The new view is made while WebView2 waits on this deferral. It must
        // not navigate anywhere before it is handed over.
        // SAFETY: the event's own arguments, on this thread.
        let deferral = unsafe { args.GetDeferral() }?;
        let Ok(popup) = view(&site, "Sign in", None, true) else {
            // SAFETY: as above.
            return unsafe { deferral.Complete() };
        };
        // SAFETY: handing WebView2 the new window it asked for, on its thread.
        unsafe {
            args.SetNewWindow(&popup.webview)?;
            args.SetHandled(true)?;
            let hwnd = popup.hwnd;
            let mut closing = 0;
            let _ = popup.webview.add_WindowCloseRequested(
                &WindowCloseRequestedEventHandler::create(Box::new(move |_, _| {
                    let _ = PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0));
                    Ok(())
                })),
                &mut closing,
            );
            deferral.Complete()?;
        }
        ENTRIES.with(|entries| {
            entries
                .borrow_mut()
                .entry(id)
                .or_default()
                .popups
                .push(popup);
        });
        Ok(())
    }));
    // SAFETY: a handler on this thread's view, kept by WebView2.
    unsafe {
        let _ = opener.add_NewWindowRequested(&handler, &mut token);
    }
}
