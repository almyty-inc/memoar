//! The tray on Linux: a StatusNotifierItem over D-Bus (`ksni`), which KDE,
//! GNOME with the AppIndicator extension and most other panels show.
//!
//! `ksni` runs its own small runtime, which must not be entered from the
//! engine's, so a plain thread owns the item and takes commands. When no
//! panel hosts status items the thread ends and the window behaves as it did
//! before: closing it quits.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};

use ksni::blocking::TrayMethods;
use ksni::menu::{CheckmarkItem, StandardItem};
use ksni::{Icon, MenuItem, ToolTip};
use nsh_platform_linux::gtk4 as gtk;
use nsh_platform_linux::gtk4::glib;
use nsh_platform_linux::gtk4::prelude::*;

use super::icon::{self, Style};
use super::model::{Action, Entry, Glyph, TrayView};

/// Set when the person quits, so the window's close is let through.
static QUITTING: AtomicBool = AtomicBool::new(false);

enum Command {
    Update(TrayView),
    Show,
    Quit,
}

pub(super) struct LinuxTray {
    commands: std::sync::Mutex<Sender<Command>>,
}

impl LinuxTray {
    pub(super) fn start(actions: Sender<Action>, start_hidden: bool) -> Self {
        let (commands, inbox) = channel();
        let _ = std::thread::Builder::new()
            .name("memoar-tray".into())
            .spawn(move || run(actions, inbox, start_hidden));
        Self {
            commands: std::sync::Mutex::new(commands),
        }
    }

    fn send(&self, command: Command) {
        if let Ok(commands) = self.commands.lock() {
            let _ = commands.send(command);
        }
    }
}

impl super::Tray for LinuxTray {
    fn update(&self, view: &TrayView) {
        self.send(Command::Update(view.clone()));
    }

    fn show_window(&self) {
        self.send(Command::Show);
    }

    fn quit(&self) {
        self.send(Command::Quit);
    }
}

struct Item {
    view: Option<TrayView>,
    actions: Sender<Action>,
}

fn run(actions: Sender<Action>, inbox: Receiver<Command>, start_hidden: bool) {
    let item = Item {
        view: None,
        actions,
    };
    let Ok(handle) = item.spawn() else {
        // No panel shows status items here: keep the window as it is.
        eprintln!("memoar: no system tray host, the window stays open");
        return;
    };
    on_main(move || take_close(start_hidden));
    for command in inbox {
        match command {
            Command::Update(view) => {
                handle.update(|item| item.view = Some(view));
            }
            Command::Show => on_main(show),
            Command::Quit => {
                handle.shutdown().wait();
                QUITTING.store(true, Ordering::Release);
                on_main(|| {
                    for window in windows() {
                        window.close();
                    }
                });
                return;
            }
        }
    }
}

fn on_main(work: impl FnOnce() + Send + 'static) {
    glib::MainContext::default().invoke(work);
}

fn windows() -> Vec<gtk::Window> {
    gtk::Window::list_toplevels()
        .into_iter()
        .filter_map(|widget| widget.downcast::<gtk::Window>().ok())
        .collect()
}

/// From now on closing the window hides it, and with `start_hidden` it hides
/// now.
fn take_close(start_hidden: bool) {
    for window in windows() {
        window.connect_close_request(|window| {
            if QUITTING.load(Ordering::Acquire) {
                glib::Propagation::Proceed
            } else {
                window.set_visible(false);
                glib::Propagation::Stop
            }
        });
        if start_hidden {
            window.set_visible(false);
        }
    }
}

fn show() {
    for window in windows() {
        window.set_visible(true);
        window.present();
    }
}

/// ARGB32 in network byte order, as the specification asks.
fn pixmap(glyph: Glyph, size: u32) -> Icon {
    let pixels = icon::render(glyph, size, Style::Color);
    let data = pixels
        .rgba
        .chunks(4)
        .flat_map(|p| [p[3], p[0], p[1], p[2]])
        .collect();
    Icon {
        width: size as i32,
        height: size as i32,
        data,
    }
}

/// A label as the menu shows it: an underscore marks an access key.
fn label(text: &str) -> String {
    text.replace('_', "__")
}

impl ksni::Tray for Item {
    fn id(&self) -> String {
        "dev.memoar.desktop".to_owned()
    }

    fn title(&self) -> String {
        "memoar".to_owned()
    }

    fn icon_pixmap(&self) -> Vec<Icon> {
        let glyph = self.view.as_ref().map_or(Glyph::Syncing, |view| view.glyph);
        [22, 32, 48].map(|size| pixmap(glyph, size)).into()
    }

    fn tool_tip(&self) -> ToolTip {
        ToolTip {
            title: self
                .view
                .as_ref()
                .map_or_else(|| "memoar".to_owned(), |view| view.tooltip.clone()),
            ..Default::default()
        }
    }

    fn activate(&mut self, _x: i32, _y: i32) {
        let _ = self.actions.send(Action::ShowWindow);
    }

    fn menu(&self) -> Vec<MenuItem<Self>> {
        let Some(view) = &self.view else {
            return Vec::new();
        };
        view.entries
            .iter()
            .map(|entry| match entry {
                Entry::Separator => MenuItem::Separator,
                Entry::Info(text) => StandardItem {
                    label: label(text),
                    enabled: false,
                    ..Default::default()
                }
                .into(),
                Entry::Item {
                    label: text,
                    action,
                    enabled,
                } => {
                    let action = *action;
                    StandardItem {
                        label: label(text),
                        enabled: *enabled,
                        activate: Box::new(move |item: &mut Self| {
                            let _ = item.actions.send(action);
                        }),
                        ..Default::default()
                    }
                    .into()
                }
                Entry::Check {
                    label: text,
                    action,
                    checked,
                    enabled,
                } => {
                    let action = *action;
                    CheckmarkItem {
                        label: label(text),
                        checked: *checked,
                        enabled: *enabled,
                        activate: Box::new(move |item: &mut Self| {
                            let _ = item.actions.send(action);
                        }),
                        ..Default::default()
                    }
                    .into()
                }
            })
            .collect()
    }
}
