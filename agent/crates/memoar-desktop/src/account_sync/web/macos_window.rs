//! The sign-in window on macOS: an `NSWindow` holding a `WKWebView` on the
//! service's sign-in page, and a window of its own for every popup the page
//! opens. Work and school sign-ins (Microsoft Entra, Google Workspace) open
//! popups or redirect through their identity provider, and both stay inside
//! the service's own store.

use objc2::rc::Retained;
use objc2::runtime::{NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{ClassType, DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send};
use objc2_app_kit::{
    NSApplication, NSApplicationActivationPolicy, NSBackingStoreType, NSWindow, NSWindowDelegate,
    NSWindowStyleMask,
};
use objc2_foundation::{NSNotification, NSPoint, NSRect, NSSize, NSString};
use objc2_web_kit::{
    WKNavigation, WKNavigationAction, WKNavigationDelegate, WKUIDelegate, WKWebView,
    WKWebViewConfiguration, WKWebsiteDataStore, WKWindowFeatures,
};

use super::Site;
use super::macos::{ENTRIES, load, with_entry};

/// Added to WebKit's user agent. Identity providers refuse sign-in from a
/// browser they do not recognise, and WKWebView's default agent names none.
const AGENT_SUFFIX: &str = "Version/18.0 Safari/605.1.15";

thread_local! {
    /// Closed sign-in windows, released on the next open. Releasing one from
    /// its own close notification would free its delegate while it runs.
    static RETIRED: std::cell::RefCell<Vec<SignInWindow>> = const { std::cell::RefCell::new(Vec::new()) };
}

pub(super) struct SignInWindow {
    window: Retained<NSWindow>,
    view: Retained<WKWebView>,
    _delegate: Retained<Delegate>,
    popups: Vec<(Retained<NSWindow>, Retained<WKWebView>)>,
}

impl SignInWindow {
    /// Closes the window and its popups. Call with no borrow of `ENTRIES`
    /// held: closing calls back into the delegate.
    pub(super) fn close(self) {
        for (popup, _) in &self.popups {
            popup.close();
        }
        self.window.close();
    }
}

define_class!(
    /// Hears the sign-in window close and the page open or close popups.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "MemoarAccountSignIn"]
    #[ivars = &'static str]
    pub(super) struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl NSWindowDelegate for Delegate {
        #[unsafe(method(windowDidBecomeKey:))]
        fn became_key(&self, notification: &NSNotification) {
            if let Some(window) = notification.object().and_then(|o| o.downcast::<NSWindow>().ok()) {
                restore_keyboard(&window);
            }
        }

        #[unsafe(method(windowWillClose:))]
        fn will_close(&self, notification: &NSNotification) {
            let id = *self.ivars();
            crate::tray::hide_dock_when_idle();
            let closing = notification.object();
            let is = |candidate: &NSWindow| {
                closing.as_deref().is_some_and(|object| {
                    std::ptr::eq(
                        std::ptr::from_ref(object).cast::<u8>(),
                        std::ptr::from_ref(candidate).cast::<u8>(),
                    )
                })
            };
            ENTRIES.with(|entries| {
                let mut entries = entries.borrow_mut();
                let Some(entry) = entries.get_mut(id) else { return };
                let main = entry.window.as_ref().is_some_and(|window| is(&window.window));
                if main {
                    // Not dropped here: this object is the window's delegate,
                    // and dropping the window would release it mid-call.
                    if let Some(gone) = entry.window.take() {
                        RETIRED.with(|retired| retired.borrow_mut().push(gone));
                    }
                } else if let Some(window) = entry.window.as_mut() {
                    window.popups.retain(|(popup, _)| !is(popup));
                }
            });
        }
    }

    unsafe impl WKNavigationDelegate for Delegate {
        #[unsafe(method(webView:didFinishNavigation:))]
        fn loaded(&self, view: &WKWebView, _navigation: Option<&WKNavigation>) {
            if let Some(window) = view.window() {
                restore_keyboard(&window);
            }
        }
    }

    unsafe impl WKUIDelegate for Delegate {
        #[unsafe(method_id(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:))]
        fn create(
            &self,
            _opener: &WKWebView,
            configuration: &WKWebViewConfiguration,
            _action: &WKNavigationAction,
            _features: &WKWindowFeatures,
        ) -> Option<Retained<WKWebView>> {
            let mtm = self.mtm();
            let id = *self.ivars();
            // WebKit loads the popup's page itself, into the view returned,
            // which must use the configuration it passed.
            let view = view_with(mtm, configuration);
            // SAFETY: this object is the view's UI delegate for as long as the
            // window holding both lives.
            unsafe {
                view.setUIDelegate(Some(ProtocolObject::from_ref(self)));
                view.setNavigationDelegate(Some(ProtocolObject::from_ref(self)));
            }
            let popup = window(mtm, "Sign in", &view, self);
            ENTRIES.with(|entries| {
                if let Some(window) = entries.borrow_mut().get_mut(id).and_then(|e| e.window.as_mut()) {
                    window.popups.push((popup, view.clone()));
                }
            });
            Some(view)
        }

        #[unsafe(method(webViewDidClose:))]
        fn did_close(&self, view: &WKWebView) {
            let id = *self.ivars();
            let popup = ENTRIES.with(|entries| {
                let entries = entries.borrow();
                let window = entries.get(id)?.window.as_ref()?;
                window
                    .popups
                    .iter()
                    .find(|(_, candidate)| std::ptr::eq(&**candidate, view))
                    .map(|(popup, _)| popup.clone())
            });
            if let Some(popup) = popup {
                popup.close();
            }
        }
    }
);

fn view_with(mtm: MainThreadMarker, configuration: &WKWebViewConfiguration) -> Retained<WKWebView> {
    let frame = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(480.0, 680.0));
    // SAFETY: a new view with a configuration WebKit or this module made.
    unsafe { WKWebView::initWithFrame_configuration(WKWebView::alloc(mtm), frame, configuration) }
}

/// A web view on `store`, signed in as whatever the store holds.
pub(super) fn web_view(
    mtm: MainThreadMarker,
    store: &WKWebsiteDataStore,
    delegate: Option<&Delegate>,
) -> Retained<WKWebView> {
    // SAFETY: configuring a fresh configuration on the main thread.
    let configuration = unsafe {
        let configuration = WKWebViewConfiguration::new(mtm);
        configuration.setWebsiteDataStore(store);
        configuration.setApplicationNameForUserAgent(Some(&NSString::from_str(AGENT_SUFFIX)));
        configuration
    };
    let view = view_with(mtm, &configuration);
    if let Some(delegate) = delegate {
        // SAFETY: the delegate outlives the view (both are held together).
        unsafe {
            view.setUIDelegate(Some(ProtocolObject::from_ref(delegate)));
            view.setNavigationDelegate(Some(ProtocolObject::from_ref(delegate)));
        }
    }
    view
}

/// WebKit can reset the responder during a cross-site redirect. Repair it
/// only on the active window and leave an existing text editor alone.
fn restore_keyboard(window: &NSWindow) {
    if window.isKeyWindow()
        && window
            .firstResponder()
            .is_none_or(|r| r.isKindOfClass(NSWindow::class()))
        && let Some(view) = window.contentView()
    {
        window.makeFirstResponder(Some(&view));
    }
}

/// Focus the WebKit view, including the identity provider's popup. Activating
/// a menu bar app after ordering the window can leave the main window key.
fn focus(mtm: MainThreadMarker, window: &NSWindow, view: &WKWebView) {
    let app = NSApplication::sharedApplication(mtm);
    if app.activationPolicy() != NSApplicationActivationPolicy::Regular {
        app.setActivationPolicy(NSApplicationActivationPolicy::Regular);
    }
    app.activate();
    if window.isMiniaturized() {
        window.deminiaturize(None);
    }
    window.makeKeyAndOrderFront(None);
    window.makeFirstResponder(Some(view));
}

fn window(
    mtm: MainThreadMarker,
    title: &str,
    view: &WKWebView,
    delegate: &Delegate,
) -> Retained<NSWindow> {
    let frame = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(480.0, 680.0));
    let style = NSWindowStyleMask::Titled
        | NSWindowStyleMask::Closable
        | NSWindowStyleMask::Miniaturizable
        | NSWindowStyleMask::Resizable;
    // SAFETY: a new window, kept by the caller, not released on close.
    let window = unsafe {
        let window = NSWindow::initWithContentRect_styleMask_backing_defer(
            NSWindow::alloc(mtm),
            frame,
            style,
            NSBackingStoreType::Buffered,
            false,
        );
        window.setReleasedWhenClosed(false);
        window
    };
    window.setTitle(&NSString::from_str(title));
    window.setContentView(Some(view));
    window.setDelegate(Some(ProtocolObject::from_ref(delegate)));
    window.center();
    window.setInitialFirstResponder(Some(view));
    focus(mtm, &window, view);
    window
}

/// Opens the sign-in window for `site`, or brings the open one forward.
pub(super) fn open_window(mtm: MainThreadMarker, site: &Site) {
    let retired = RETIRED.with(|retired| std::mem::take(&mut *retired.borrow_mut()));
    drop(retired);
    let open = with_entry(mtm, site, |entry| {
        entry.window.as_ref().map(|w| {
            w.popups
                .last()
                .cloned()
                .unwrap_or_else(|| (w.window.clone(), w.view.clone()))
        })
    });
    if let Some((window, view)) = open {
        focus(mtm, &window, &view);
        return;
    }
    let delegate: Retained<Delegate> = {
        let this = Delegate::alloc(mtm).set_ivars(site.id);
        // SAFETY: NSObject's designated initializer on a fresh object whose
        // ivars are set.
        unsafe { msg_send![super(this), init] }
    };
    let store = with_entry(mtm, site, |entry| entry.store.clone());
    let view = web_view(mtm, &store, Some(&delegate));
    load(&view, site.sign_in);
    let window = window(mtm, &format!("Sign in to {}", site.name), &view, &delegate);
    with_entry(mtm, site, |entry| {
        entry.window = Some(SignInWindow {
            window,
            view,
            _delegate: delegate,
            popups: Vec::new(),
        });
    });
}
