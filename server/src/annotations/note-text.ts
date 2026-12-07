import type { Annotation, AnnotationKind } from "../../libs/canonical/src/generated.js";

/**
 * Where a note keeps its words.
 *
 * Distillation, `save_note` and the web app write `markdown`. A summary or a
 * note added through `add_annotation` carries whatever object the caller sent,
 * and the keys below are the ones those callers use. The first non-empty one
 * wins, in this order, here and in the SQL that searches notes.
 */
export const NOTE_TEXT_KEYS = ["markdown", "text", "summary", "body", "note"] as const;

export type NoteKind = Extract<AnnotationKind, "note" | "summary">;

export function isNoteKind(kind: AnnotationKind): kind is NoteKind {
  return kind === "note" || kind === "summary";
}

/** The note's text, or "" when it has none. */
export function noteText(value: Record<string, unknown>): string {
  for (const key of NOTE_TEXT_KEYS) {
    const candidate = value[key];
    if (typeof candidate === "string" && candidate.trim() !== "") return candidate;
  }
  return "";
}

/** A note or summary that has something to show. A pin or a tag is never one. */
export function isNote(annotation: Annotation): boolean {
  return isNoteKind(annotation.kind) && noteText(annotation.value) !== "";
}

/** The same choice as `noteText`, as a SQL expression over a jsonb column. */
export function noteTextSql(column: string): string {
  return `coalesce(${NOTE_TEXT_KEYS.map((key) => `nullif(btrim(${column} ->> '${key}'), '')`).join(", ")}, '')`;
}
