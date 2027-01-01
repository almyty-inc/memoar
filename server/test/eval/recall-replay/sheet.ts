// The labelling sheet: one row per prompt and surfaced item, the union of
// both deciders' top items, so any pack either could build is labelled.
import type { ReplayPrompt } from "./corpus.js";
import type { PromptScores, ScoredItem } from "./score.js";

/** Items per decider that go on the sheet. Packs hold at most three. */
export const SHEET_TOP = 3;

export function csvField(value: string | number | boolean | null | undefined): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n\r]/u.test(text) ? `"${text.replaceAll("\"", "\"\"")}"` : text;
}

export function toCsv(header: readonly string[], rows: readonly (readonly (string | number | boolean | null | undefined)[])[]): string {
  return [header, ...rows].map((row) => row.map(csvField).join(",")).join("\n") + "\n";
}

/** Parses CSV with quoted fields, doubled quotes and newlines inside quotes. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    if (quoted) {
      if (character === "\"" && text[index + 1] === "\"") [field, index] = [field + "\"", index + 1];
      else if (character === "\"") quoted = false;
      else field += character;
    } else if (character === "\"") quoted = true;
    else if (character === ",") [row, field] = [[...row, field], ""];
    else if (character === "\n" || character === "\r") {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      rows.push([...row, field]);
      [row, field] = [[], ""];
    } else field += character;
  }
  if (field.length > 0 || row.length > 0) rows.push([...row, field]);
  const [header, ...body] = rows;
  if (!header) return [];
  return body.filter((cells) => cells.some((cell) => cell.length > 0))
    .map((cells) => Object.fromEntries(header.map((name, column) => [name, cells[column] ?? ""])));
}

export const SHEET_HEADER = [
  "prompt_id", "workspace", "prompt", "what_happened_next", "item_key", "baseline_rank", "baseline_score",
  "encoder_rank", "encoder_score", "role", "outcome", "stale_at_prompt", "citation", "age_days", "item_excerpt",
  "helpful", "omission_hurt", "note",
] as const;

export function sheetRows(
  prompts: readonly ReplayPrompt[], aliases: ReadonlyMap<string, string>,
  baseline: ReadonlyMap<string, PromptScores>, encoder: ReadonlyMap<string, PromptScores>,
): (string | number | boolean)[][] {
  const rows: (string | number | boolean)[][] = [];
  for (const prompt of prompts) {
    const left = baseline.get(prompt.id)?.items.slice(0, SHEET_TOP) ?? [];
    const right = encoder.get(prompt.id)?.items.slice(0, SHEET_TOP) ?? [];
    const union = new Map<string, ScoredItem>();
    for (const item of [...left, ...right]) if (!union.has(item.key)) union.set(item.key, item);
    const rank = (items: readonly ScoredItem[], key: string) => items.findIndex((item) => item.key === key) + 1 || "";
    const score = (items: readonly ScoredItem[], key: string) => items.find((item) => item.key === key)?.score.toFixed(4) ?? "";
    const fullLeft = baseline.get(prompt.id)?.items ?? [];
    const fullRight = encoder.get(prompt.id)?.items ?? [];
    for (const item of union.values()) {
      const encoderItem = fullRight.find((other) => other.key === item.key);
      rows.push([
        prompt.id, aliases.get(prompt.workspace) ?? "", prompt.text.slice(0, 900), prompt.after, item.key,
        rank(left, item.key), score(fullLeft, item.key), rank(right, item.key), score(fullRight, item.key),
        encoderItem?.role ?? item.role, encoderItem?.outcome ?? item.outcome, encoderItem?.staleAtPrompt ?? item.staleAtPrompt,
        `${item.sessionId.slice(0, 8)} turns ${item.turnStart}-${item.turnEnd}`,
        Math.round((Date.parse(prompt.at) - Date.parse(item.writtenAt)) / 86_400_000), item.excerpt, "", "", "",
      ]);
    }
  }
  return rows;
}
