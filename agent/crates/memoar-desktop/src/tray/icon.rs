//! The tray icon, drawn in code: the memoar Thread mark with a badge for the
//! state.
//!
//! Drawn rather than shipped as images so one function serves the three
//! platforms at the sizes each asks for, and so the drawing can be tested.
//! macOS takes a template (black with alpha, tinted by the menu bar). Windows
//! and Linux take colour, because their panels do not tint.

use super::model::Glyph;

/// How the icon is coloured.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Style {
    /// Black with alpha only: macOS draws it in the menu bar's own colour.
    Template,
    Color,
}

/// Straight (not premultiplied) RGBA, row by row from the top.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pixels {
    pub size: u32,
    pub rgba: Vec<u8>,
}

type Rgb = [f32; 3];

const BLACK: Rgb = [0.0, 0.0, 0.0];
const MARK: Rgb = [0.239, 0.545, 1.0];
const SYNCING: Rgb = [0.149, 0.773, 0.812];
const ATTENTION: Rgb = [0.949, 0.333, 0.353];
const PAUSED: Rgb = [0.604, 0.639, 0.710];

/// A shape on a 24 by 24 grid.
#[derive(Clone, Copy)]
enum Shape {
    /// A line from one point to another with round ends, of this width.
    Line([f32; 2], [f32; 2], f32),
    Disk([f32; 2], f32),
    /// A ring of this radius and width, open between two angles (radians,
    /// clockwise from the right).
    Arc([f32; 2], f32, f32, f32, f32),
    Rect([f32; 2], [f32; 2]),
    /// The memoar Thread mark ([`on_mark`]).
    Mark,
}

impl Shape {
    fn contains(self, x: f32, y: f32) -> bool {
        match self {
            Shape::Line(a, b, width) => segment_distance([x, y], a, b) <= width / 2.0,
            Shape::Disk(c, r) => (x - c[0]).hypot(y - c[1]) <= r,
            Shape::Arc(c, r, width, gap_from, gap_to) => {
                let d = (x - c[0]).hypot(y - c[1]);
                let angle = (y - c[1]).atan2(x - c[0]);
                (d - r).abs() <= width / 2.0 && !(gap_from..=gap_to).contains(&angle)
            }
            Shape::Rect(min, max) => x >= min[0] && x <= max[0] && y >= min[1] && y <= max[1],
            Shape::Mark => on_mark(x, y),
        }
    }
}

fn segment_distance(p: [f32; 2], a: [f32; 2], b: [f32; 2]) -> f32 {
    let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
    let length = dx * dx + dy * dy;
    let t = if length == 0.0 {
        0.0
    } else {
        (((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length).clamp(0.0, 1.0)
    };
    (p[0] - (a[0] + t * dx)).hypot(p[1] - (a[1] + t * dy))
}

enum Layer {
    Paint(Shape, Rgb, f32),
    /// Clears what is under it, to set a badge apart from the mark.
    Clear(Shape),
}

const NODES: [[f32; 2]; 5] = [
    [3.5, 20.5],
    [3.5, 3.5],
    [12.0, 13.5],
    [20.5, 3.5],
    [20.5, 20.5],
];
const BADGE: [f32; 2] = [18.5, 18.5];

/// Whether a point is on the Thread: its four strokes and five nodes, as one
/// shape so that a dimmed mark is evenly dimmed where they overlap.
fn on_mark(x: f32, y: f32) -> bool {
    NODES
        .windows(2)
        .any(|pair| Shape::Line(pair[0], pair[1], 2.4).contains(x, y))
        || NODES
            .iter()
            .any(|node| Shape::Disk(*node, 2.5).contains(x, y))
}

fn mark(color: Rgb, alpha: f32) -> Vec<Layer> {
    vec![Layer::Paint(Shape::Mark, color, alpha)]
}

fn badge(glyph: Glyph, tint: impl Fn(Rgb) -> Rgb) -> Vec<Layer> {
    let clear = Layer::Clear(Shape::Disk(BADGE, 6.8));
    match glyph {
        Glyph::UpToDate => Vec::new(),
        Glyph::Syncing => vec![
            clear,
            Layer::Paint(Shape::Arc(BADGE, 3.6, 2.2, -1.9, -0.9), tint(SYNCING), 1.0),
            Layer::Paint(Shape::Disk([20.6, 15.2], 1.5), tint(SYNCING), 1.0),
        ],
        Glyph::Attention => vec![
            clear,
            Layer::Paint(Shape::Disk(BADGE, 5.4), tint(ATTENTION), 1.0),
            Layer::Clear(Shape::Rect([17.6, 14.6], [19.4, 19.4])),
            Layer::Clear(Shape::Disk([18.5, 21.6], 1.1)),
        ],
        Glyph::Paused => vec![
            clear,
            Layer::Paint(Shape::Rect([15.2, 13.6], [17.6, 23.4]), tint(PAUSED), 1.0),
            Layer::Paint(Shape::Rect([19.4, 13.6], [21.8, 23.4]), tint(PAUSED), 1.0),
        ],
    }
}

fn layers(glyph: Glyph, style: Style) -> Vec<Layer> {
    let tint = move |color: Rgb| match style {
        Style::Template => BLACK,
        Style::Color => color,
    };
    // The mark steps back when the badge carries the news.
    let alpha = match glyph {
        Glyph::UpToDate | Glyph::Syncing => 1.0,
        Glyph::Attention | Glyph::Paused => 0.55,
    };
    let mut all = mark(tint(MARK), alpha);
    all.extend(badge(glyph, tint));
    all
}

/// Samples per pixel along each axis, for smooth edges.
const SAMPLES: u32 = 4;

/// The icon for `glyph`, `size` pixels square.
#[must_use]
pub fn render(glyph: Glyph, size: u32, style: Style) -> Pixels {
    let layers = layers(glyph, style);
    let scale = 24.0 / size as f32;
    let mut rgba = Vec::with_capacity((size * size * 4) as usize);
    for py in 0..size {
        for px in 0..size {
            // Premultiplied while compositing.
            let mut out = [0.0_f32; 4];
            for layer in &layers {
                let (shape, paint) = match layer {
                    Layer::Paint(shape, color, alpha) => (*shape, Some((*color, *alpha))),
                    Layer::Clear(shape) => (*shape, None),
                };
                let cover = coverage(shape, px, py, scale);
                if cover == 0.0 {
                    continue;
                }
                match paint {
                    Some((color, alpha)) => {
                        let a = alpha * cover;
                        for channel in 0..3 {
                            out[channel] = color[channel] * a + out[channel] * (1.0 - a);
                        }
                        out[3] = a + out[3] * (1.0 - a);
                    }
                    None => out.iter_mut().for_each(|value| *value *= 1.0 - cover),
                }
            }
            let alpha = out[3];
            for value in &out[..3] {
                let straight = if alpha > 0.0 { value / alpha } else { 0.0 };
                rgba.push(to_byte(straight));
            }
            rgba.push(to_byte(alpha));
        }
    }
    Pixels { size, rgba }
}

fn coverage(shape: Shape, px: u32, py: u32, scale: f32) -> f32 {
    let mut inside = 0;
    for sy in 0..SAMPLES {
        for sx in 0..SAMPLES {
            let x = (px as f32 + (sx as f32 + 0.5) / SAMPLES as f32) * scale;
            let y = (py as f32 + (sy as f32 + 0.5) / SAMPLES as f32) * scale;
            if shape.contains(x, y) {
                inside += 1;
            }
        }
    }
    inside as f32 / (SAMPLES * SAMPLES) as f32
}

fn to_byte(value: f32) -> u8 {
    (value.clamp(0.0, 1.0) * 255.0).round() as u8
}

#[cfg(test)]
mod tests {
    use super::*;

    const GLYPHS: [Glyph; 4] = [
        Glyph::UpToDate,
        Glyph::Syncing,
        Glyph::Attention,
        Glyph::Paused,
    ];

    fn alpha_at(pixels: &Pixels, x: u32, y: u32) -> u8 {
        pixels.rgba[((y * pixels.size + x) * 4 + 3) as usize]
    }

    #[test]
    fn every_state_draws_a_different_icon_of_the_asked_size() {
        let icons: Vec<Pixels> = GLYPHS
            .iter()
            .map(|glyph| render(*glyph, 32, Style::Color))
            .collect();
        for icon in &icons {
            assert_eq!(icon.rgba.len(), 32 * 32 * 4);
            assert!(icon.rgba.chunks(4).any(|pixel| pixel[3] == 255));
        }
        for (i, a) in icons.iter().enumerate() {
            for b in &icons[i + 1..] {
                assert_ne!(a, b);
            }
        }
    }

    #[test]
    fn a_template_is_black_with_alpha_only() {
        for glyph in GLYPHS {
            let icon = render(glyph, 36, Style::Template);
            assert!(
                icon.rgba.chunks(4).all(|pixel| pixel[..3] == [0, 0, 0]),
                "{glyph:?} has colour in a template"
            );
        }
    }

    #[test]
    fn the_mark_fills_the_corners_and_the_edges_stay_clear() {
        let icon = render(Glyph::UpToDate, 24, Style::Color);
        assert_eq!(alpha_at(&icon, 3, 3), 255, "the top left node");
        assert_eq!(alpha_at(&icon, 12, 22), 0, "below the middle of the M");
        assert_eq!(alpha_at(&icon, 0, 12), 0);
    }

    #[test]
    fn the_attention_badge_is_red_and_the_mark_steps_back() {
        let icon = render(Glyph::Attention, 24, Style::Color);
        let at = |x: u32, y: u32| {
            let i = ((y * 24 + x) * 4) as usize;
            icon.rgba[i..i + 4].to_vec()
        };
        let badge = at(15, 18);
        assert!(badge[0] > 200 && badge[1] < 120, "red badge, got {badge:?}");
        assert!(at(3, 3)[3] < 200, "the mark is dimmed");
    }
}
