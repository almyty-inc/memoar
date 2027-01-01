//! Adaptive colours for the window content.

use nsh_core::ui::AdaptiveColor;
use nsh_core::ui::prelude::*;

pub(crate) struct Look {
    pub canvas: AdaptiveColor,
    pub surface: AdaptiveColor,
    pub button: AdaptiveColor,
    /// Wells: the segmented control, a switch's track when off.
    pub inset: AdaptiveColor,
    pub rule: AdaptiveColor,
    pub control: AdaptiveColor,
    pub text: AdaptiveColor,
    pub text_2: AdaptiveColor,
    pub link: AdaptiveColor,
    pub primary: AdaptiveColor,
    pub primary_hover: AdaptiveColor,
    pub on_primary: AdaptiveColor,
    pub danger: AdaptiveColor,
    pub warning: AdaptiveColor,
    pub ok: AdaptiveColor,
}

const BRAND: Look = Look {
    canvas: AdaptiveColor::rgb(0xeef6fd, 0x101827),
    surface: AdaptiveColor::rgb(0xffffff, 0x162235),
    button: AdaptiveColor::rgb(0xffffff, 0x203149),
    inset: AdaptiveColor::rgb(0xeff3f8, 0x1d2b42),
    rule: AdaptiveColor::rgb(0xe6ebf2, 0x2a3a52),
    control: AdaptiveColor::rgb(0xc9d3e1, 0x4a5d78),
    text: AdaptiveColor::rgb(0x141e30, 0xedf3fc),
    text_2: AdaptiveColor::rgb(0x5c6980, 0xacbad0),
    link: AdaptiveColor::rgb(0x185fca, 0x7ab5ff),
    primary: AdaptiveColor::rgb(0x1469ec, 0x7ab5ff),
    primary_hover: AdaptiveColor::rgb(0x105bd0, 0x9cc8ff),
    on_primary: AdaptiveColor::rgb(0xffffff, 0x0d2440),
    danger: AdaptiveColor::rgb(0xb72e35, 0xffb3bc),
    warning: AdaptiveColor::rgb(0x8e651f, 0xf0cf85),
    ok: AdaptiveColor::rgb(0x276c52, 0x86dbb4),
};

/// Memoar's product field, shared with web/src/styles/tokens.css.
pub(super) fn canvas() -> View {
    view()
        .bg(BRAND.canvas)
        .bg_linear(deg(135.0))
        .gradient_from(AdaptiveColor::rgb(0xeaf1ff, 0x172d53))
        .gradient_via(AdaptiveColor::rgb(0xe5f8ff, 0x173b4b))
        .gradient_via_position(percentage(0.45))
        .gradient_to(AdaptiveColor::rgb(0xe6fcf1, 0x17382e))
}

pub(crate) fn look() -> &'static Look {
    &BRAND
}

/// A line one device pixel thick, so it is crisp at any scale.
pub(crate) fn hair() -> f32 {
    1.0 / pixel_ratio().max(1.0)
}

/// How long a state change animates: none when the system asks for less
/// motion.
pub(crate) fn motion() -> f32 {
    if reduce_motion() { 0.0 } else { 150.0 }
}
