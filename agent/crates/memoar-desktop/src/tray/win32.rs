//! The tray on Windows: a notification-area icon (`Shell_NotifyIconW`) owned
//! by a hidden window on a thread of its own, with a popup menu.
//!
//! Left click shows the window, right click opens the menu. The NSH window is
//! found once it is visible and its close button is redirected to hide it
//! ([`win32_window`]).

use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Mutex, OnceLock};

use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Shell::{
    NIF_ICON, NIF_MESSAGE, NIF_TIP, NIM_ADD, NIM_DELETE, NIM_MODIFY, NOTIFY_ICON_MESSAGE,
    NOTIFYICONDATAW, Shell_NotifyIconW,
};
use windows::Win32::UI::WindowsAndMessaging::{
    AppendMenuW, CreatePopupMenu, CreateWindowExW, DefWindowProcW, DestroyIcon, DestroyMenu,
    DestroyWindow, DispatchMessageW, GetCursorPos, GetMessageW, HICON, KillTimer, MF_CHECKED,
    MF_GRAYED, MF_SEPARATOR, MF_STRING, MSG, PostMessageW, PostQuitMessage, RegisterClassW,
    RegisterWindowMessageW, SetForegroundWindow, SetTimer, TPM_BOTTOMALIGN, TPM_RETURNCMD,
    TPM_RIGHTBUTTON, TrackPopupMenu, TranslateMessage, WINDOW_EX_STYLE, WINDOW_STYLE, WM_APP,
    WM_LBUTTONUP, WM_NULL, WM_RBUTTONUP, WM_TIMER, WNDCLASSW,
};
use windows::core::{HSTRING, PCWSTR, w};

use super::model::{Action, Entry, TrayView};
use super::win32_window as window;

const CALLBACK: u32 = WM_APP + 1;
const UPDATE: u32 = WM_APP + 2;
const SHOW: u32 = WM_APP + 3;
const QUIT: u32 = WM_APP + 4;
const FIND_TIMER: usize = 1;

/// What the engine thread and the tray thread share. One tray per process.
struct Shared {
    actions: Mutex<Sender<Action>>,
    view: Mutex<Option<TrayView>>,
    /// The tray's own window, 0 until it exists.
    hwnd: AtomicIsize,
    start_hidden: AtomicBool,
}

static SHARED: OnceLock<Shared> = OnceLock::new();

pub(super) struct WinTray;

impl WinTray {
    pub(super) fn start(actions: Sender<Action>, start_hidden: bool) -> Self {
        let shared = Shared {
            actions: Mutex::new(actions),
            view: Mutex::new(None),
            hwnd: AtomicIsize::new(0),
            start_hidden: AtomicBool::new(start_hidden),
        };
        if SHARED.set(shared).is_ok() {
            let _ = std::thread::Builder::new()
                .name("memoar-tray".into())
                .spawn(run);
        }
        Self
    }
}

fn post(message: u32) {
    let Some(shared) = SHARED.get() else {
        return;
    };
    let hwnd = shared.hwnd.load(Ordering::Acquire);
    if hwnd != 0 {
        // SAFETY: a window this process made. If it is already gone the call
        // fails, which is harmless.
        let _ = unsafe { PostMessageW(Some(HWND(hwnd as _)), message, WPARAM(0), LPARAM(0)) };
    }
}

impl super::Tray for WinTray {
    fn update(&self, view: &TrayView) {
        if let Some(shared) = SHARED.get() {
            *shared.view.lock().unwrap_or_else(|e| e.into_inner()) = Some(view.clone());
            post(UPDATE);
        }
    }

    fn show_window(&self) {
        post(SHOW);
    }

    fn quit(&self) {
        post(QUIT);
    }
}

thread_local! {
    static ICON: std::cell::Cell<Option<HICON>> = const { std::cell::Cell::new(None) };
    static TASKBAR_CREATED: std::cell::Cell<u32> = const { std::cell::Cell::new(0) };
}

/// The tray thread: its window, then its message loop until quit.
fn run() {
    let class = w!("MemoarTray");
    // SAFETY: the class structure is valid for the call and the window
    // procedure lives for the program. The window is hidden: a plain top-level
    // window (not message-only) so it receives `TaskbarCreated` when Explorer
    // restarts and the icon must be added again.
    let hwnd = unsafe {
        let instance = GetModuleHandleW(None).unwrap_or_default();
        let wc = WNDCLASSW {
            lpfnWndProc: Some(proc),
            hInstance: instance.into(),
            lpszClassName: class,
            ..Default::default()
        };
        RegisterClassW(&wc);
        TASKBAR_CREATED.with(|c| c.set(RegisterWindowMessageW(w!("TaskbarCreated"))));
        CreateWindowExW(
            WINDOW_EX_STYLE(0),
            class,
            w!("memoar"),
            WINDOW_STYLE(0),
            0,
            0,
            0,
            0,
            None,
            None,
            Some(instance.into()),
            None,
        )
    };
    let Ok(hwnd) = hwnd else {
        return;
    };
    if let Some(shared) = SHARED.get() {
        shared.hwnd.store(hwnd.0 as isize, Ordering::Release);
    }
    notify(hwnd, NIM_ADD);
    // SAFETY: a timer on this thread's window, killed once the NSH window is
    // found.
    unsafe { SetTimer(Some(hwnd), FIND_TIMER, 100, None) };
    let mut msg = MSG::default();
    // SAFETY: the standard message loop.
    unsafe {
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}

/// Adds or refreshes the icon from the current view.
fn notify(hwnd: HWND, message: NOTIFY_ICON_MESSAGE) {
    let view = SHARED
        .get()
        .and_then(|shared| shared.view.lock().ok().and_then(|view| view.clone()));
    let mut data = NOTIFYICONDATAW {
        cbSize: std::mem::size_of::<NOTIFYICONDATAW>() as u32,
        hWnd: hwnd,
        uID: 1,
        uFlags: NIF_MESSAGE | NIF_TIP | NIF_ICON,
        uCallbackMessage: CALLBACK,
        ..Default::default()
    };
    let glyph = view
        .as_ref()
        .map_or(super::Glyph::Syncing, |view| view.glyph);
    if let Some(icon) = window::icon(glyph) {
        data.hIcon = icon;
        if let Some(old) = ICON.with(|cell| cell.replace(Some(icon))) {
            // SAFETY: the icon this thread made for the previous call. The
            // shell copies the one it shows.
            let _ = unsafe { DestroyIcon(old) };
        }
    }
    let tip = view.map_or_else(|| "memoar".to_owned(), |view| view.tooltip);
    for (slot, unit) in data.szTip.iter_mut().zip(tip.encode_utf16().take(127)) {
        *slot = unit;
    }
    // SAFETY: `data` is fully initialised for the call.
    let _ = unsafe { Shell_NotifyIconW(message, &data) };
}

fn send(action: Action) {
    if let Some(shared) = SHARED.get()
        && let Ok(actions) = shared.actions.lock()
    {
        let _ = actions.send(action);
    }
}

/// Opens the menu at the pointer and reports what was picked.
fn menu(hwnd: HWND) {
    let Some(view) = SHARED
        .get()
        .and_then(|shared| shared.view.lock().ok().and_then(|view| view.clone()))
    else {
        return;
    };
    // SAFETY: a menu made, shown and destroyed here, owned by this thread's
    // window. `SetForegroundWindow` first and `WM_NULL` after are what the
    // notification area needs for the menu to close when focus moves away.
    unsafe {
        let Ok(menu) = CreatePopupMenu() else {
            return;
        };
        for entry in &view.entries {
            let _ = match entry {
                Entry::Separator => AppendMenuW(menu, MF_SEPARATOR, 0, PCWSTR::null()),
                Entry::Info(text) => {
                    AppendMenuW(menu, MF_STRING | MF_GRAYED, 0, &HSTRING::from(text))
                }
                Entry::Item {
                    label,
                    action,
                    enabled,
                } => {
                    let flags = if *enabled {
                        MF_STRING
                    } else {
                        MF_STRING | MF_GRAYED
                    };
                    AppendMenuW(menu, flags, action.id() as usize, &HSTRING::from(label))
                }
                Entry::Check {
                    label,
                    action,
                    checked,
                    enabled,
                } => {
                    let mut flags = MF_STRING;
                    if !*enabled {
                        flags |= MF_GRAYED;
                    }
                    if *checked {
                        flags |= MF_CHECKED;
                    }
                    AppendMenuW(menu, flags, action.id() as usize, &HSTRING::from(label))
                }
            };
        }
        let mut point = POINT::default();
        let _ = GetCursorPos(&mut point);
        let _ = SetForegroundWindow(hwnd);
        let picked = TrackPopupMenu(
            menu,
            TPM_RETURNCMD | TPM_RIGHTBUTTON | TPM_BOTTOMALIGN,
            point.x,
            point.y,
            None,
            hwnd,
            None,
        );
        let _ = PostMessageW(Some(hwnd), WM_NULL, WPARAM(0), LPARAM(0));
        let _ = DestroyMenu(menu);
        if let Some(action) = u32::try_from(picked.0).ok().and_then(Action::from_id) {
            send(action);
        }
    }
}

unsafe extern "system" fn proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match msg {
        CALLBACK => match lparam.0 as u32 {
            WM_LBUTTONUP => window::show(),
            WM_RBUTTONUP => menu(hwnd),
            _ => {}
        },
        UPDATE => notify(hwnd, NIM_MODIFY),
        SHOW => window::show(),
        QUIT => {
            notify(hwnd, NIM_DELETE);
            window::close();
            // SAFETY: this thread's own window and loop.
            unsafe {
                let _ = DestroyWindow(hwnd);
                PostQuitMessage(0);
            }
        }
        WM_TIMER if wparam.0 == FIND_TIMER => {
            let hide = SHARED
                .get()
                .is_some_and(|shared| shared.start_hidden.load(Ordering::Acquire));
            if window::adopt(hide) {
                // SAFETY: the timer set in `run`.
                let _ = unsafe { KillTimer(Some(hwnd), FIND_TIMER) };
            }
        }
        _ if msg == TASKBAR_CREATED.with(std::cell::Cell::get) && msg != 0 => {
            notify(hwnd, NIM_ADD);
        }
        // SAFETY: default handling.
        _ => return unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
    }
    LRESULT(0)
}
