//! Keep window controls, dragging and title placement with the operating system.
use nsh_core::desktop::TitleBarStyle;
use nsh_core::ui::desktop::set_title_bar;

pub(crate) fn configure() {
    set_title_bar(TitleBarStyle::Default, None);
}
