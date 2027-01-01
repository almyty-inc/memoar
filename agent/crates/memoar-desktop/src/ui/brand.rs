//! memoar by almyty: the Thread mark, the wordmark, the endorsement line and
//! the typefaces.
//!
//! The marks are the brand's SVG files, unchanged, drawn by NSH's SVG
//! renderer from `data:` URIs, so they need no asset location and look the
//! same on every desktop. The fonts ship in `assets/fonts` (both OFL): the
//! UI set registers them for packaged apps and `nsh test`, and `main.rs`
//! registers the same files for `cargo run`.

use nsh_core::ui::FontWeight;
use nsh_core::ui::prelude::*;

use super::look::look;

/// Manrope, the variable font, every weight.
pub(crate) const SANS: &str = "Manrope";
/// JetBrains Mono, for ids and paths.
pub(crate) const MONO: &str = "JetBrains Mono";

pub(crate) const MANROPE_TTF: &[u8] = include_bytes!("../../assets/fonts/Manrope.ttf");
pub(crate) const MONO_TTF: &[u8] = include_bytes!("../../assets/fonts/JetBrainsMono-Regular.ttf");

const MEMOAR_MARK: &str = include_str!("../../assets/brand/memoar-mark.svg");
const ALMYTY_MARK: &str = include_str!("../../assets/brand/almyty-mark.svg");

/// `svg` as a `data:` URI: the characters a URI cannot carry escaped.
fn data_uri(svg: &str) -> String {
    let mut out = String::from("data:image/svg+xml;utf8,");
    for c in svg.chars() {
        match c {
            '%' => out.push_str("%25"),
            '#' => out.push_str("%23"),
            '<' => out.push_str("%3C"),
            '>' => out.push_str("%3E"),
            '"' => out.push_str("%22"),
            '\n' | '\r' => out.push(' '),
            c => out.push(c),
        }
    }
    out
}

/// The Thread mark at `height` points (never below 16), its width in the
/// mark's own proportion.
pub(crate) fn mark(height: f32) -> impl IntoElement {
    let height = height.max(16.0);
    image(data_uri(MEMOAR_MARK))
        .w(px(height * 28.0 / 30.0))
        .h(px(height))
        .label(|| "memoar".to_owned())
}

/// The mark and "memoar" in Manrope 600, lowercase, tight.
pub(crate) fn wordmark(size: f32) -> impl IntoElement {
    view()
        .flex_row()
        .items_center()
        .gap(px(size * 0.4))
        .child(mark(size * 1.15))
        .child(
            text("memoar")
                .font_family(SANS)
                .text_size(px(size))
                .font_weight(FontWeight::SEMIBOLD)
                .letter_spacing(px(-0.05 * size)),
        )
}

/// "memoar by [bolt] almyty", in small secondary text.
pub(crate) fn endorsement() -> impl IntoElement {
    let l = look();
    let words = |w: &'static str| text(w).text_size(px(12.0)).text_color(l.text_2);
    view()
        .flex_row()
        .items_center()
        .justify_center()
        .gap(px(5.0))
        .child(words("memoar by"))
        .child(
            image(data_uri(ALMYTY_MARK))
                .w(px(11.0))
                .h(px(13.0))
                .label(|| "almyty".to_owned()),
        )
        .child(words("almyty").font_weight(FontWeight::SEMIBOLD))
}

/// The small marks in web/src/components/AgentMark.tsx. Keep the name next
/// to the mark so colour and initials are never required for identification.
fn provider_style(name: &str) -> (String, u32, u32) {
    let (letters, start, end) = match name {
        "Claude Code" => ("CC", 0xe0865f, 0xc2552f),
        "Claude" => ("CL", 0xe0865f, 0xc2552f),
        "ChatGPT" => ("CH", 0x2fbf8f, 0x178a66),
        "Codex CLI" => ("CX", 0x3a3f48, 0x15181d),
        "Antigravity CLI" => ("AG", 0x5b8def, 0x3a5bd9),
        "Cursor" => ("CU", 0x8a94a6, 0x5d6676),
        "OpenCode" => ("OC", 0x2fbf8f, 0x178a66),
        "GitHub Copilot" => ("CP", 0xc26be0, 0x9443b3),
        "Goose" => ("GO", 0xd9a52b, 0xa9781a),
        "Roo Code" => ("RO", 0x6f86a8, 0x4b5f7d),
        "Kilo Code" => ("KI", 0x6f86a8, 0x4b5f7d),
        _ => {
            let mut words = name.split_whitespace();
            let first = words.next().unwrap_or_default();
            let letters = if let Some(second) = words.next() {
                first
                    .chars()
                    .take(1)
                    .chain(second.chars().take(1))
                    .collect()
            } else {
                first.chars().take(2).collect::<String>()
            };
            return (letters.to_uppercase(), 0x6f86a8, 0x4b5f7d);
        }
    };
    (letters.to_owned(), start, end)
}

pub(crate) fn provider_mark(name: &str) -> View {
    use nsh_core::ui::AdaptiveColor;

    let (letters, start, end) = provider_style(name);
    view()
        .w(px(22.0))
        .h(px(22.0))
        .rounded(px(7.0))
        .bg_linear_to_br()
        .gradient_from(AdaptiveColor::rgb(start, start))
        .gradient_to(AdaptiveColor::rgb(end, end))
        .items_center()
        .justify_center()
        .child(
            text(letters)
                .font_family(SANS)
                .font_weight(FontWeight::BOLD)
                .text_size(px(10.0))
                .text_color(AdaptiveColor::rgb(0xffffff, 0xffffff)),
        )
}

#[cfg(test)]
mod tests {
    use super::data_uri;

    #[test]
    fn a_mark_becomes_a_data_uri_without_raw_markup() {
        let uri = data_uri("<svg fill=\"#2775F7\">\n</svg>");
        assert_eq!(
            uri,
            "data:image/svg+xml;utf8,%3Csvg fill=%22%232775F7%22%3E %3C/svg%3E"
        );
    }

    #[test]
    fn provider_initials_match_the_archive() {
        for (name, mark) in [
            ("Claude", "CL"),
            ("Claude Code", "CC"),
            ("Codex CLI", "CX"),
            ("GitHub Copilot", "CP"),
            ("Antigravity CLI", "AG"),
            ("Zed", "ZE"),
            ("Mistral Vibe", "MV"),
        ] {
            assert_eq!(super::provider_style(name).0, mark);
        }
    }
}
