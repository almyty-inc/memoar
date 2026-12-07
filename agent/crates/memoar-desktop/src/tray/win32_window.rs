//! The NSH window as the Windows tray sees it, and the tray's icon bitmaps.
//!
//! NSH's window runs on its own UI thread. It is found by its class among this
//! process' windows, and its window procedure is wrapped so that closing it
//! hides it while the tray is there. Quitting lets the close through.

use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};

use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    BI_RGB, BITMAPINFO, BITMAPINFOHEADER, CreateBitmap, CreateDIBSection, DIB_RGB_COLORS,
    DeleteObject, HGDIOBJ,
};
use windows::Win32::System::Threading::GetCurrentProcessId;
use windows::Win32::UI::WindowsAndMessaging::{
    CallWindowProcW, CreateIconIndirect, EnumWindows, GWLP_WNDPROC, GetClassNameW, GetParent,
    GetWindowLongPtrW, GetWindowThreadProcessId, HICON, ICONINFO, IsWindowVisible, PostMessageW,
    SW_HIDE, SW_SHOW, SetForegroundWindow, SetWindowLongPtrW, ShowWindowAsync, WM_CLOSE, WNDPROC,
};
use windows::core::BOOL;

use super::icon::{self, Style};
use super::model::Glyph;

/// NSH 0.2.0's window class (`nsh-platform-windows`, `window.rs`).
const NSH_CLASS: &str = "NshWindow";
/// The notification area's icon size at 100% scaling is 16, and 32 keeps it
/// sharp at 200%. Windows scales the one it gets.
const ICON_PIXELS: u32 = 32;

static MAIN: AtomicIsize = AtomicIsize::new(0);
static PREVIOUS: AtomicIsize = AtomicIsize::new(0);
static QUITTING: AtomicBool = AtomicBool::new(false);

fn main_window() -> Option<HWND> {
    let raw = MAIN.load(Ordering::Acquire);
    (raw != 0).then_some(HWND(raw as _))
}

unsafe extern "system" fn find(hwnd: HWND, found: LPARAM) -> BOOL {
    let mut pid = 0;
    let mut class = [0_u16; 32];
    // SAFETY: plain queries on a window handle EnumWindows gave, and
    // `found` points at the `isize` `adopt` passed.
    unsafe {
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        let length = GetClassNameW(hwnd, &mut class).max(0) as usize;
        let ours = pid == GetCurrentProcessId()
            && String::from_utf16_lossy(&class[..length]) == NSH_CLASS
            && GetParent(hwnd).is_err()
            && IsWindowVisible(hwnd).as_bool();
        if ours {
            *(found.0 as *mut isize) = hwnd.0 as isize;
            return BOOL(0);
        }
    }
    BOOL(1)
}

/// Hides the window on close from now on, once NSH has shown it. False while
/// it is not there yet.
pub(super) fn adopt(start_hidden: bool) -> bool {
    let mut found: isize = 0;
    // SAFETY: `find` writes only through the pointer to `found`, which
    // outlives the call.
    let _ = unsafe { EnumWindows(Some(find), LPARAM(&mut found as *mut isize as isize)) };
    if found == 0 {
        return false;
    }
    let hwnd = HWND(found as _);
    MAIN.store(found, Ordering::Release);
    // SAFETY: a window of this process, so its procedure may be read and
    // replaced from this thread. NSH's procedure is stored before `closer`
    // is installed, because `closer` runs on NSH's UI thread at once and
    // hands it everything it does not handle.
    unsafe {
        PREVIOUS.store(GetWindowLongPtrW(hwnd, GWLP_WNDPROC), Ordering::Release);
        SetWindowLongPtrW(hwnd, GWLP_WNDPROC, closer as *const () as usize as isize);
    }
    if start_hidden {
        // SAFETY: an asynchronous show request to a window of this process.
        let _ = unsafe { ShowWindowAsync(hwnd, SW_HIDE) };
    }
    true
}

unsafe extern "system" fn closer(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if msg == WM_CLOSE && !QUITTING.load(Ordering::Acquire) {
        // SAFETY: hides this very window, on its own thread.
        let _ = unsafe { ShowWindowAsync(hwnd, SW_HIDE) };
        return LRESULT(0);
    }
    // SAFETY: `PREVIOUS` holds NSH's window procedure, stored before this one
    // was installed. A window procedure pointer round-trips through `isize`.
    unsafe {
        let previous: WNDPROC = std::mem::transmute(PREVIOUS.load(Ordering::Acquire));
        CallWindowProcW(previous, hwnd, msg, wparam, lparam)
    }
}

pub(super) fn show() {
    if let Some(hwnd) = main_window() {
        // SAFETY: requests to a window of this process.
        unsafe {
            let _ = ShowWindowAsync(hwnd, SW_SHOW);
            let _ = SetForegroundWindow(hwnd);
        }
    }
}

/// Closes the NSH window for good, which ends its message loop and the app.
pub(super) fn close() {
    QUITTING.store(true, Ordering::Release);
    match main_window() {
        // SAFETY: a window of this process.
        Some(hwnd) => {
            let _ = unsafe { PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0)) };
        }
        None => std::process::exit(0),
    }
}

/// The glyph as an icon with an alpha channel.
pub(super) fn icon(glyph: Glyph) -> Option<HICON> {
    let pixels = icon::render(glyph, ICON_PIXELS, Style::Color);
    let side = pixels.size as i32;
    let info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: side,
            // Negative: rows from the top, as the pixels are.
            biHeight: -side,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
    // SAFETY: a 32-bit top-down DIB of `side` by `side` pixels. Its buffer
    // holds `side * side * 4` bytes, the length of `pixels.rgba`, and is
    // written once in BGRA order before the bitmaps are handed to
    // `CreateIconIndirect`, which copies them, and deleted after.
    unsafe {
        let color = CreateDIBSection(None, &info, DIB_RGB_COLORS, &mut bits, None, 0).ok()?;
        let target = std::slice::from_raw_parts_mut(bits.cast::<u8>(), pixels.rgba.len());
        for (to, from) in target.chunks_mut(4).zip(pixels.rgba.chunks(4)) {
            to.copy_from_slice(&[from[2], from[1], from[0], from[3]]);
        }
        let mask = CreateBitmap(side, side, 1, 1, None);
        let made = CreateIconIndirect(&ICONINFO {
            fIcon: true.into(),
            hbmMask: mask,
            hbmColor: color,
            ..Default::default()
        });
        let _ = DeleteObject(HGDIOBJ(color.0));
        let _ = DeleteObject(HGDIOBJ(mask.0));
        made.ok()
    }
}
