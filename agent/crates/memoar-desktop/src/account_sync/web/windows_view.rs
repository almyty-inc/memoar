//! WebView2 views on their own UI thread: the window class, one window per
//! view, and the environment per service.
//!
//! Everything here runs on the account-sync UI thread (`windows.rs`), which
//! is a single-threaded COM apartment with a message loop, as WebView2
//! requires. The views stay in a thread-local there.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::mpsc;

use webview2_com::Microsoft::Web::WebView2::Win32::{
    CreateCoreWebView2EnvironmentWithOptions, ICoreWebView2, ICoreWebView2Controller,
    ICoreWebView2Environment,
};
use webview2_com::{
    CreateCoreWebView2ControllerCompletedHandler, CreateCoreWebView2EnvironmentCompletedHandler,
    NavigationCompletedEventHandler, wait_with_pump,
};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    CS_HREDRAW, CS_VREDRAW, CW_USEDEFAULT, CreateWindowExW, DefWindowProcW, DestroyWindow,
    GetClientRect, RegisterClassW, SW_SHOW, SetForegroundWindow, ShowWindow, WINDOW_EX_STYLE,
    WM_CLOSE, WM_SIZE, WNDCLASSW, WS_OVERLAPPEDWINDOW,
};
use windows::core::{HSTRING, PCWSTR, w};

use super::Site;

const CLASS: PCWSTR = w!("MemoarAccountSync");

pub(super) struct View {
    pub(super) hwnd: HWND,
    pub(super) controller: ICoreWebView2Controller,
    pub(super) webview: ICoreWebView2,
    pub(super) loaded: Rc<Cell<bool>>,
}

impl View {
    pub(super) fn close(self) {
        // SAFETY: the controller and window belong to this thread.
        unsafe {
            let _ = self.controller.Close();
            let _ = DestroyWindow(self.hwnd);
        }
    }
}

#[derive(Default)]
pub(super) struct Entry {
    pub(super) environment: Option<ICoreWebView2Environment>,
    pub(super) hidden: Option<View>,
    pub(super) window: Option<View>,
    pub(super) popups: Vec<View>,
}

thread_local! {
    pub(super) static ENTRIES: RefCell<HashMap<&'static str, Entry>> = RefCell::new(HashMap::new());
}

/// Registers the window class. Once, on the UI thread.
pub(super) fn register() {
    // SAFETY: a class with a static name and this module's procedure.
    unsafe {
        let instance = GetModuleHandleW(None).unwrap_or_default();
        let class = WNDCLASSW {
            style: CS_HREDRAW | CS_VREDRAW,
            lpfnWndProc: Some(procedure),
            hInstance: instance.into(),
            lpszClassName: CLASS,
            ..Default::default()
        };
        RegisterClassW(&class);
    }
}

fn fit(view: &View) {
    let mut rect = RECT::default();
    // SAFETY: the window and controller belong to this thread.
    unsafe {
        let _ = GetClientRect(view.hwnd, &mut rect);
        let _ = view.controller.SetBounds(rect);
    }
}

unsafe extern "system" fn procedure(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_SIZE => {
            ENTRIES.with(|entries| {
                if let Ok(entries) = entries.try_borrow() {
                    for entry in entries.values() {
                        let views = entry.window.iter().chain(entry.popups.iter());
                        for view in views.filter(|view| view.hwnd == hwnd) {
                            fit(view);
                        }
                    }
                }
            });
        }
        WM_CLOSE => {
            // Taken out of the table before it is destroyed: destroying sends
            // messages that come back here.
            let closing = ENTRIES.with(|entries| {
                let mut entries = entries.try_borrow_mut().ok()?;
                entries.values_mut().find_map(|entry| {
                    if entry.window.as_ref().is_some_and(|view| view.hwnd == hwnd) {
                        let mut gone = vec![entry.window.take()?];
                        gone.append(&mut entry.popups);
                        return Some(gone);
                    }
                    let at = entry.popups.iter().position(|view| view.hwnd == hwnd)?;
                    Some(vec![entry.popups.remove(at)])
                })
            });
            if let Some(views) = closing {
                for view in views {
                    view.close();
                }
                return LRESULT(0);
            }
        }
        _ => {}
    }
    // SAFETY: the default procedure for a window of this class.
    unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
}

fn window(title: &str, visible: bool) -> Result<HWND, String> {
    // SAFETY: a top-level window of this module's class, on this thread.
    let hwnd = unsafe {
        CreateWindowExW(
            WINDOW_EX_STYLE::default(),
            CLASS,
            &HSTRING::from(title),
            WS_OVERLAPPEDWINDOW,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            480,
            680,
            None,
            None,
            GetModuleHandleW(None).ok().map(Into::into),
            None,
        )
    }
    .map_err(|error| error.to_string())?;
    if visible {
        // SAFETY: the window was just made on this thread.
        unsafe {
            let _ = ShowWindow(hwnd, SW_SHOW);
            let _ = SetForegroundWindow(hwnd);
        }
    }
    Ok(hwnd)
}

/// The service's environment, made on first use with its user data folder
/// in the service's own directory. Waits, pumping messages, while WebView2
/// starts its browser process.
pub(super) fn environment(site: &Site) -> Result<ICoreWebView2Environment, String> {
    let kept = ENTRIES.with(|entries| {
        entries
            .borrow()
            .get(site.id)
            .and_then(|e| e.environment.clone())
    });
    if let Some(environment) = kept {
        return Ok(environment);
    }
    let _ = std::fs::create_dir_all(&site.data_dir);
    let folder = HSTRING::from(site.data_dir.as_os_str());
    let (tx, rx) = mpsc::channel();
    let handler =
        CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |error, made| {
            let _ = tx.send(
                error
                    .map_err(|e| e.to_string())
                    .and_then(|()| made.ok_or_else(|| "no environment".to_owned())),
            );
            Ok(())
        }));
    // SAFETY: a documented call with a folder that outlives it and a handler
    // WebView2 keeps until it completes.
    unsafe { CreateCoreWebView2EnvironmentWithOptions(PCWSTR::null(), &folder, None, &handler) }
        .map_err(|error| format!("WebView2 is not available: {error}"))?;
    let environment = wait_with_pump(rx).map_err(|error| format!("{error:?}"))??;
    ENTRIES.with(|entries| {
        entries.borrow_mut().entry(site.id).or_default().environment = Some(environment.clone());
    });
    Ok(environment)
}

fn controller(
    environment: &ICoreWebView2Environment,
    hwnd: HWND,
) -> Result<ICoreWebView2Controller, String> {
    let (tx, rx) = mpsc::channel();
    let handler =
        CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |error, made| {
            let _ = tx.send(
                error
                    .map_err(|e| e.to_string())
                    .and_then(|()| made.ok_or_else(|| "no controller".to_owned())),
            );
            Ok(())
        }));
    // SAFETY: a window of this thread and a handler WebView2 keeps.
    unsafe { environment.CreateCoreWebView2Controller(hwnd, &handler) }
        .map_err(|e| e.to_string())?;
    wait_with_pump(rx).map_err(|error| format!("{error:?}"))?
}

/// A view in a window of its own, loading `url` when there is one.
pub(super) fn view(
    site: &Site,
    title: &str,
    url: Option<&str>,
    visible: bool,
) -> Result<View, String> {
    let environment = environment(site)?;
    let hwnd = window(title, visible)?;
    let controller = controller(&environment, hwnd)?;
    // SAFETY: the controller was made on this thread.
    let webview = unsafe { controller.CoreWebView2() }.map_err(|e| e.to_string())?;
    let loaded = Rc::new(Cell::new(false));
    let flag = loaded.clone();
    let mut token = 0;
    // SAFETY: handlers on this thread's view, kept by WebView2.
    unsafe {
        let _ = webview.add_NavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |_, _| {
                flag.set(true);
                Ok(())
            })),
            &mut token,
        );
        let _ = controller.SetIsVisible(visible);
        if let Some(url) = url {
            let _ = webview.Navigate(&HSTRING::from(url));
        }
    }
    let view = View {
        hwnd,
        controller,
        webview,
        loaded,
    };
    fit(&view);
    Ok(view)
}
