//! The notes section drawn above a transcript's turns.

use ratatui::style::Modifier;
use ratatui::text::{Line, Span};
use serde_json::Value;

use super::markdown;
use crate::tui::notes::Note;
use crate::tui::style;
use crate::tui::text::truncate;

const INDENT: &str = "    ";

/// "Notes (2)", then each note: what it is, who wrote it, when, which turn,
/// and its text. Nothing at all for a session without notes.
pub(crate) fn lines(notes: &[Note], turns: &[Value], columns: usize) -> Vec<Line<'static>> {
    if notes.is_empty() {
        return Vec::new();
    }
    let mut out = vec![Line::from(vec![
        Span::styled(
            format!("  {} Notes", style::glyphs().bar),
            style::accent().add_modifier(Modifier::BOLD),
        ),
        Span::styled(format!(" ({})", notes.len()), style::dim()),
    ])];
    for note in notes {
        let mut head = vec![
            Span::styled(format!("  {} ", note.kind_label()), style::bold()),
            Span::styled(note.author.clone(), style::accent()),
        ];
        let mut facts = vec![note.when()];
        if let Some(turn) = &note.turn_id {
            facts.push(turn_label(turn, turns));
        }
        if let Some(topic) = &note.topic {
            facts.push(topic.clone());
        }
        let facts: Vec<String> = facts.into_iter().filter(|fact| !fact.is_empty()).collect();
        if !facts.is_empty() {
            head.push(Span::styled(
                format!("  {}", facts.join("  ")),
                style::dim(),
            ));
        }
        let used: usize = head
            .iter()
            .map(|span| crate::tui::text::width(&span.content))
            .sum();
        if used > columns {
            let text: String = head.iter().map(|span| span.content.as_ref()).collect();
            out.push(Line::styled(truncate(&text, columns), style::bold()));
        } else {
            out.push(Line::from(head));
        }
        out.extend(markdown::lines(&note.text, columns, INDENT, style::plain()));
    }
    out.push(Line::default());
    out
}

/// "on turn 4" for a loaded turn. A turn further down has not been read yet.
fn turn_label(turn_id: &str, turns: &[Value]) -> String {
    turns
        .iter()
        .find(|turn| turn.get("id").and_then(Value::as_str) == Some(turn_id))
        .and_then(|turn| turn.get("ordinal").and_then(Value::as_u64))
        .map_or_else(
            || "on a later turn".to_owned(),
            |ordinal| format!("on turn {}", ordinal + 1),
        )
}
