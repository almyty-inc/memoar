//! Adaptive colours for the window content.

use nsh_core::ui::AdaptiveColor;
use nsh_core::ui::prelude::*;

pub(crate) struct Look {
    pub canvas: AdaptiveColor,
    /// Wells: the segmented control, a switch's track when off.
    pub inset: AdaptiveColor,
    pub rule: AdaptiveColor,
    pub text: AdaptiveColor,
    pub text_2: AdaptiveColor,
    pub primary: AdaptiveColor,
    pub primary_hover: AdaptiveColor,
    pub on_primary: AdaptiveColor,
    pub danger: AdaptiveColor,
    pub warning: AdaptiveColor,
    pub ok: AdaptiveColor,
}

const BRAND: Look = Look {
    canvas: AdaptiveColor::rgb(0xffffff, 0x1e1e20),
    inset: AdaptiveColor::rgb(0xeff3f8, 0x2d2d30),
    rule: AdaptiveColor::rgb(0xdedee3, 0x424245),
    text: AdaptiveColor::rgb(0x1d1d1f, 0xedf3fc),
    text_2: AdaptiveColor::rgb(0x606068, 0xb9b9c0),
    primary: AdaptiveColor::rgb(0x1469ec, 0x7ab5ff),
    primary_hover: AdaptiveColor::rgb(0x105bd0, 0x96c4ff),
    on_primary: AdaptiveColor::rgb(0xffffff, 0x0d2440),
    danger: AdaptiveColor::rgb(0xb72e35, 0xffb3bc),
    warning: AdaptiveColor::rgb(0x9a5b00, 0xf5c36b),
    ok: AdaptiveColor::rgb(0x276c52, 0x86dbb4),
};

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
