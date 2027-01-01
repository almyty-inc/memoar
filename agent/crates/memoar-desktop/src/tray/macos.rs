//! The tray on macOS: an `NSStatusItem` with a template image and a menu.
//!
//! AppKit objects live on the main thread only, so every call here is queued
//! to it and the objects stay in a thread-local there. Only a hidden app
//! runs as an accessory. A visible window needs normal keyboard activation.

use std::cell::RefCell;
use std::sync::mpsc::Sender;

use dispatch2::DispatchQueue;
use objc2::rc::Retained;
use objc2::runtime::{NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{
    AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel,
};
use objc2_app_kit::{
    NSApplication, NSApplicationActivationPolicy, NSBitmapFormat, NSBitmapImageRep,
    NSControlStateValueOff, NSControlStateValueOn, NSDeviceRGBColorSpace, NSImage, NSMenu,
    NSMenuItem, NSStatusBar, NSStatusItem, NSVariableStatusItemLength, NSWindow, NSWindowDelegate,
    NSWindowStyleMask,
};
use objc2_foundation::{NSNotification, NSSize, NSString};

use super::icon::{self, Style};
use super::model::{Action, Entry, TrayView};

/// The icon's size in the menu bar, in points, drawn at twice that in pixels.
const POINTS: f64 = 18.0;

define_class!(
    /// Receives the menu's picks and hands them to the engine.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "MemoarTrayTarget"]
    #[ivars = Sender<Action>]
    struct Target;

    unsafe impl NSObjectProtocol for Target {}

    impl Target {
        #[unsafe(method(pick:))]
        fn pick(&self, item: &NSMenuItem) {
            if let Some(action) = u32::try_from(item.tag()).ok().and_then(Action::from_id) {
                let _ = self.ivars().send(action);
            }
        }
    }
);

define_class!(
    /// Hides the window on close: the app keeps syncing in the menu bar.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "MemoarWindowDelegate"]
    struct Closer;

    unsafe impl NSObjectProtocol for Closer {}

    unsafe impl NSWindowDelegate for Closer {
        #[unsafe(method(windowDidBecomeKey:))]
        fn became_key(&self, _: &NSNotification) {
            let app = NSApplication::sharedApplication(self.mtm());
            if app.activationPolicy() != NSApplicationActivationPolicy::Regular {
                app.setActivationPolicy(NSApplicationActivationPolicy::Regular);
            }
        }

        #[unsafe(method(windowShouldClose:))]
        fn should_close(&self, window: &NSWindow) -> bool {
            window.orderOut(None);
            hide_dock_when_idle();
            false
        }
    }
);

struct Installed {
    item: Retained<NSStatusItem>,
    menu: Retained<NSMenu>,
    target: Retained<Target>,
    window: Option<Retained<NSWindow>>,
    _closer: Retained<Closer>,
}

thread_local! {
    static INSTALLED: RefCell<Option<Installed>> = const { RefCell::new(None) };
}

pub(super) struct MacTray;

impl MacTray {
    pub(super) fn start(actions: Sender<Action>, start_hidden: bool) -> Self {
        on_main(move |mtm| install(mtm, actions, start_hidden));
        Self
    }
}

impl super::Tray for MacTray {
    fn update(&self, view: &TrayView) {
        let view = view.clone();
        on_main(move |mtm| {
            INSTALLED.with(|installed| {
                if let Some(installed) = installed.borrow().as_ref() {
                    apply(mtm, installed, &view);
                }
            });
        });
    }

    fn show_window(&self) {
        on_main(|mtm| {
            INSTALLED.with(|installed| {
                if let Some(window) = installed.borrow().as_ref().and_then(|i| i.window.clone()) {
                    show(mtm, &window);
                }
            });
        });
    }

    fn quit(&self) {
        on_main(|_| {
            if let Some(installed) = INSTALLED.with(|installed| installed.borrow_mut().take()) {
                NSStatusBar::systemStatusBar().removeStatusItem(&installed.item);
            }
            nsh_platform_macos::quit_app();
        });
    }
}

fn on_main(work: impl FnOnce(MainThreadMarker) + Send + 'static) {
    DispatchQueue::main().exec_async(move || {
        if let Some(mtm) = MainThreadMarker::new() {
            work(mtm);
        }
    });
}

/// The NSH window: the titled one `run_app` opened.
fn app_window(app: &NSApplication) -> Option<Retained<NSWindow>> {
    app.windows()
        .iter()
        .find(|window| window.styleMask().contains(NSWindowStyleMask::Titled))
}

fn install(mtm: MainThreadMarker, actions: Sender<Action>, start_hidden: bool) {
    let app = NSApplication::sharedApplication(mtm);
    // No window means no AppKit app around this engine (`nsh test` runs
    // headless): leave the menu bar alone.
    let Some(window) = app_window(&app) else {
        return;
    };
    // The packaged runner otherwise opens a 1200 x 800 window for a single
    // column. Keep isolated test windows out of the user's saved layout.
    window.setContentMinSize(NSSize::new(540.0, 420.0));
    let remember = std::env::var_os("MEMOAR_DESKTOP_STATE_DIR").is_none();
    let frame = NSString::from_str("MemoarMainWindow");
    if !remember || !window.setFrameUsingName(&frame) {
        window.setContentSize(NSSize::new(560.0, 680.0));
        window.center();
    }
    if remember {
        let _ = window.setFrameAutosaveName(&frame);
    }
    let item = NSStatusBar::systemStatusBar().statusItemWithLength(NSVariableStatusItemLength);
    let menu = NSMenu::new(mtm);
    menu.setAutoenablesItems(false);
    item.setMenu(Some(&menu));
    let target: Retained<Target> = {
        let this = Target::alloc(mtm).set_ivars(actions);
        // SAFETY: NSObject's designated initializer on a freshly allocated
        // object whose ivars are set.
        unsafe { msg_send![super(this), init] }
    };
    // SAFETY: NSObject's designated initializer.
    let closer: Retained<Closer> = unsafe { msg_send![Closer::alloc(mtm), init] };
    window.setDelegate(Some(ProtocolObject::from_ref(&*closer)));
    if start_hidden {
        window.orderOut(None);
        app.setActivationPolicy(NSApplicationActivationPolicy::Accessory);
    }
    INSTALLED.with(|installed| {
        *installed.borrow_mut() = Some(Installed {
            item,
            menu,
            target,
            window: Some(window),
            _closer: closer,
        });
    });
}

/// Check on the next event loop turn, after AppKit has finished closing
/// the window. An open sign-in or popup still needs normal app activation.
pub(crate) fn hide_dock_when_idle() {
    on_main(|mtm| {
        if !INSTALLED.with(|installed| installed.borrow().is_some()) {
            return;
        }
        let app = NSApplication::sharedApplication(mtm);
        if !app
            .windows()
            .iter()
            .any(|w| w.isVisible() && w.styleMask().contains(NSWindowStyleMask::Titled))
        {
            app.setActivationPolicy(NSApplicationActivationPolicy::Accessory);
        }
    });
}

fn show(mtm: MainThreadMarker, window: &NSWindow) {
    let app = NSApplication::sharedApplication(mtm);
    app.setActivationPolicy(NSApplicationActivationPolicy::Regular);
    if window.isMiniaturized() {
        window.deminiaturize(None);
    }
    app.activate();
    window.makeKeyAndOrderFront(None);
}

fn apply(mtm: MainThreadMarker, installed: &Installed, view: &TrayView) {
    if let Some(button) = installed.item.button(mtm) {
        button.setImage(image(view).as_deref());
        button.setToolTip(Some(&NSString::from_str(&view.tooltip)));
    }
    let menu = &installed.menu;
    menu.removeAllItems();
    for entry in &view.entries {
        let item = match entry {
            Entry::Separator => NSMenuItem::separatorItem(mtm),
            Entry::Info(text) => {
                let item = menu_item(mtm, text, None);
                item.setEnabled(false);
                item
            }
            Entry::Item {
                label,
                action,
                enabled,
            } => picker(mtm, installed, label, *action, *enabled),
            Entry::Check {
                label,
                action,
                checked,
                enabled,
            } => {
                let item = picker(mtm, installed, label, *action, *enabled);
                item.setState(if *checked {
                    NSControlStateValueOn
                } else {
                    NSControlStateValueOff
                });
                item
            }
        };
        menu.addItem(&item);
    }
}

fn menu_item(
    mtm: MainThreadMarker,
    label: &str,
    action: Option<objc2::runtime::Sel>,
) -> Retained<NSMenuItem> {
    // SAFETY: `pick:` is the target's method, taking the item as sender.
    unsafe {
        NSMenuItem::initWithTitle_action_keyEquivalent(
            NSMenuItem::alloc(mtm),
            &NSString::from_str(label),
            action,
            &NSString::from_str(""),
        )
    }
}

fn picker(
    mtm: MainThreadMarker,
    installed: &Installed,
    label: &str,
    action: Action,
    enabled: bool,
) -> Retained<NSMenuItem> {
    let item = menu_item(mtm, label, Some(sel!(pick:)));
    // SAFETY: the target lives in `INSTALLED` as long as the menu does.
    unsafe { item.setTarget(Some(&installed.target)) };
    item.setTag(action.id() as isize);
    item.setEnabled(enabled);
    item
}

/// The glyph as a template image, which macOS tints for light and dark bars.
fn image(view: &TrayView) -> Option<Retained<NSImage>> {
    let pixels = icon::render(view.glyph, (POINTS * 2.0) as u32, Style::Template);
    let side = pixels.size as isize;
    // SAFETY: a null `planes` makes the rep allocate its own buffer, of
    // `side * side` RGBA pixels at 8 bits each, as described here.
    let rep = unsafe {
        NSBitmapImageRep::initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bitmapFormat_bytesPerRow_bitsPerPixel(
            NSBitmapImageRep::alloc(),
            std::ptr::null_mut(),
            side,
            side,
            8,
            4,
            true,
            false,
            NSDeviceRGBColorSpace,
            NSBitmapFormat::AlphaNonpremultiplied,
            side * 4,
            32,
        )
    }?;
    let data = rep.bitmapData();
    if data.is_null() {
        return None;
    }
    // SAFETY: the rep's buffer holds `side * side * 4` bytes (its rows are
    // exactly `side * 4` bytes, as asked), which is the length of `rgba`.
    unsafe { std::ptr::copy_nonoverlapping(pixels.rgba.as_ptr(), data, pixels.rgba.len()) };
    let size = NSSize::new(POINTS, POINTS);
    rep.setSize(size);
    let image = NSImage::initWithSize(NSImage::alloc(), size);
    image.addRepresentation(&rep);
    image.setTemplate(true);
    Some(image)
}
