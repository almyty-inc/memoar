//! Drives account sync's web view against a local stand-in site, to check on
//! a desktop that the platform's web view loads a page, keeps its cookies,
//! runs header scripts, reports statuses and opens the sign-in window.
//!
//! cargo run --example web_probe -- [screenshot.png]
//!
//! Talks to 127.0.0.1 only. Never to a real chat service. The store it makes
//! is named `memoar-probe` and is deleted before it exits.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::time::Duration;

use memoar_desktop::account_sync::service::{Method, Request};
use memoar_desktop::account_sync::web::{self, Site};

const PAGE: &str = "<!doctype html><title>Probe sign-in</title><body><h1>Probe sign-in</h1><form><input id=email placeholder=email autofocus></form></body>";
/// Bytes no text decoding survives: a PNG signature with a NUL and 0xFF.
const FILE: &[u8] = &[
    0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe, 0x80,
];

fn serve() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let address = listener.local_addr().expect("address");
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut reader = BufReader::new(stream.try_clone().expect("clone"));
            let mut line = String::new();
            let _ = reader.read_line(&mut line);
            let mut headers = Vec::new();
            let mut length = 0;
            loop {
                let mut header = String::new();
                if reader.read_line(&mut header).unwrap_or(0) == 0 || header.trim().is_empty() {
                    break;
                }
                let lower = header.to_ascii_lowercase();
                if let Some(value) = lower.strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap_or(0);
                }
                headers.push(header.trim().to_owned());
            }
            let mut body = vec![0; length];
            let _ = reader.read_exact(&mut body);
            let path = line.split_whitespace().nth(1).unwrap_or("/").to_owned();
            let has = |name: &str| {
                headers
                    .iter()
                    .find(|h| h.to_ascii_lowercase().starts_with(name))
                    .map(|h| h.split_once(':').map_or("", |(_, v)| v.trim()).to_owned())
            };
            let (status, extra, content) = match path.as_str() {
                "/api/echo" => (
                    "200 OK",
                    "Content-Type: application/json\r\n".to_owned(),
                    serde_json::json!({
                        "method": line.split_whitespace().next(),
                        "cookie": has("cookie:"),
                        "auth": has("authorization:").is_some(),
                        "body": String::from_utf8_lossy(&body),
                    })
                    .to_string()
                    .into_bytes(),
                ),
                "/api/slow" => (
                    "429 Too Many Requests",
                    "Retry-After: 7\r\n".to_owned(),
                    Vec::new(),
                ),
                "/api/file" => (
                    "200 OK",
                    "Content-Type: image/png\r\n".to_owned(),
                    FILE.to_vec(),
                ),
                _ => (
                    "200 OK",
                    "Content-Type: text/html\r\nSet-Cookie: probe=1; Path=/\r\n".to_owned(),
                    PAGE.as_bytes().to_vec(),
                ),
            };
            let mut stream = stream;
            let _ = write!(
                stream,
                "HTTP/1.1 {status}\r\n{extra}Content-Length: {}\r\nConnection: close\r\n\r\n",
                content.len()
            );
            let _ = stream.write_all(&content);
        }
    });
    format!("http://{address}")
}

fn leak(text: String) -> &'static str {
    Box::leak(text.into_boxed_str())
}

fn check(what: &str, ok: bool) -> bool {
    println!("{} {what}", if ok { "ok  " } else { "FAIL" });
    ok
}

fn probe(shot: Option<String>) -> bool {
    let origin = serve();
    let host = web::host().expect("this system has a web view account sync can use");
    let site = Site {
        id: "memoar-probe",
        name: "Probe",
        home: leak(format!("{origin}/robots.txt")),
        sign_in: leak(format!("{origin}/")),
        data_dir: std::env::temp_dir().join("memoar-web-probe"),
    };
    let url = |path: &str| format!("{origin}{path}");
    let mut all = true;

    let echo = host
        .send(&site, &Request::get(url("/api/echo")))
        .expect("echo");
    let body: serde_json::Value = serde_json::from_str(&echo.body).unwrap_or_default();
    all &= check("a request returns the status and body", echo.status == 200);
    all &= check(
        "the page's cookie goes with it",
        body["cookie"]
            .as_str()
            .is_some_and(|c| c.contains("probe=1")),
    );
    let authed = host
        .send(
            &site,
            &Request::get(url("/api/echo"))
                .with_headers("return { Authorization: 'Bearer probe' };"),
        )
        .expect("authed");
    all &= check(
        "a header script adds its headers",
        authed.body.contains("\"auth\":true"),
    );
    let refused = host
        .send(
            &site,
            &Request::get(url("/api/echo")).with_headers("return null;"),
        )
        .expect("refused");
    all &= check(
        "a header script with no sign-in reads as 401",
        refused.status == 401,
    );
    let posted = host
        .send(
            &site,
            &Request {
                url: url("/api/echo"),
                method: Method::Post {
                    body: "f.req=1".to_owned(),
                    content_type: "application/x-www-form-urlencoded",
                },
                headers: None,
                form: None,
                binary: false,
                anonymous: false,
            },
        )
        .expect("post");
    all &= check(
        "a POST sends its body",
        posted.body.contains("\"method\":\"POST\"") && posted.body.contains("f.req=1"),
    );
    let slow = host
        .send(&site, &Request::get(url("/api/slow")))
        .expect("slow");
    all &= check(
        "a 429 and its Retry-After come back",
        slow.status == 429 && slow.retry_after == Some(7),
    );
    let file = host
        .send(&site, &Request::get(url("/api/file")).binary())
        .expect("file");
    all &= check(
        "a file comes back byte for byte with its type",
        file.bytes().is_ok_and(|bytes| bytes == FILE)
            && file.content_type.as_deref() == Some("image/png"),
    );
    host.release(&site);

    host.open_sign_in(&site);
    std::thread::sleep(Duration::from_secs(3));
    all &= check("the sign-in window opens", host.sign_in_open(&site));
    if let Some(path) = shot {
        all &= check("the sign-in window was captured", capture(&path));
    }
    host.close_sign_in(&site);
    std::thread::sleep(Duration::from_millis(500));
    all &= check("the sign-in window closes", !host.sign_in_open(&site));
    let forgotten = host.forget(&site);
    if let Err(error) = &forgotten {
        eprintln!("     {error}");
    }
    all &= check("the stored session is deleted", forgotten.is_ok());
    all
}

#[cfg(target_os = "macos")]
fn capture(path: &str) -> bool {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSApplication;
    let (tx, rx) = std::sync::mpsc::channel();
    dispatch2::DispatchQueue::main().exec_async(move || {
        let mtm = MainThreadMarker::new().expect("main");
        let number = NSApplication::sharedApplication(mtm)
            .windows()
            .iter()
            .find(|w| w.title().to_string() == "Sign in to Probe")
            .map(|w| w.windowNumber());
        let _ = tx.send(number);
    });
    let Ok(Some(number)) = rx.recv_timeout(Duration::from_secs(5)) else {
        return false;
    };
    std::process::Command::new("screencapture")
        .args(["-x", "-o", &format!("-l{number}"), path])
        .status()
        .is_ok_and(|status| status.success())
}

#[cfg(not(target_os = "macos"))]
fn capture(_path: &str) -> bool {
    false
}

#[cfg(target_os = "macos")]
fn main() {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSApplication, NSApplicationActivationPolicy};
    let shot = std::env::args().nth(1);
    let mtm = MainThreadMarker::new().expect("main thread");
    let app = NSApplication::sharedApplication(mtm);
    app.setActivationPolicy(NSApplicationActivationPolicy::Accessory);
    std::thread::spawn(move || {
        let ok = probe(shot);
        std::process::exit(if ok { 0 } else { 1 });
    });
    app.run();
}

/// GTK's main loop on this thread, as NSH's GTK backend runs it.
#[cfg(target_os = "linux")]
fn main() {
    use webkit6::{glib, gtk};
    gtk::init().expect("GTK starts (is there a display?)");
    let main_loop = glib::MainLoop::new(None, false);
    let (done, result) = std::sync::mpsc::channel();
    let quit = main_loop.clone();
    std::thread::spawn(move || {
        let _ = done.send(probe(None));
        // Ended from the main loop's own thread: WebKit aborts when the
        // process exits from another thread while its loop runs.
        glib::MainContext::default().invoke(move || quit.quit());
    });
    main_loop.run();
    let ok = result.recv().unwrap_or(false);
    std::process::exit(if ok { 0 } else { 1 });
}

/// The account-sync thread runs its own message loop on Windows.
#[cfg(target_os = "windows")]
fn main() {
    let ok = probe(None);
    std::process::exit(if ok { 0 } else { 1 });
}
