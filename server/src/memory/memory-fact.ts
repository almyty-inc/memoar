import type { Annotation } from "../../libs/canonical/src/generated.js";

/** What a fact is about. The first four are what distillation produces. */
export const MEMORY_FACT_KINDS = ["decision", "solution", "environment", "convention", "fact"] as const;
export type MemoryFactKind = (typeof MEMORY_FACT_KINDS)[number];

/** Who wrote the fact down: a distillation run, a person, or an agent over MCP. */
export type MemoryFactOrigin = "distillation" | "manual" | "agent";

/** One fact, as `GET /memory/facts` returns it. */
export interface MemoryFact {
  id: string;
  sessionId: string;
  sessionTitle: string | null;
  workspace: string | null;
  topic: string | null;
  kind: MemoryFactKind;
  markdown: string;
  turnStart: number | null;
  turnEnd: number | null;
  origin: MemoryFactOrigin;
  createdAt: string;
  updatedAt: string;
}

/**
 * Whether an annotation is a fact.
 *
 * A fact is a note with markdown in it. Distillation, `save_note` over MCP and
 * the web app all write that shape, so one predicate covers the three of them,
 * and the export agents read uses the same one.
 */
export function isMemoryFact(annotation: Annotation): boolean {
  return annotation.kind === "note" && typeof annotation.value.markdown === "string" && annotation.value.markdown.trim() !== "";
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function turn(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

function sourceOf(value: Record<string, unknown>): Record<string, unknown> {
  const source = value.source;
  return source && typeof source === "object" && !Array.isArray(source) ? source as Record<string, unknown> : {};
}

export function factOrigin(value: Record<string, unknown>): MemoryFactOrigin {
  if (value.provenance === "distillation") return "distillation";
  if (value.source === "mcp") return "agent";
  return "manual";
}

export function factKind(value: Record<string, unknown>): MemoryFactKind {
  const kind = value.memoryKind;
  return MEMORY_FACT_KINDS.includes(kind as MemoryFactKind) ? kind as MemoryFactKind : "fact";
}

/** The fact an annotation holds, joined to the session it cites. */
export function toMemoryFact(annotation: Annotation, session: { title: string; workspace: string } | undefined): MemoryFact {
  const value = annotation.value;
  const source = sourceOf(value);
  return {
    id: annotation.id,
    sessionId: annotation.sessionId,
    sessionTitle: session?.title ?? null,
    workspace: session?.workspace ?? text(value.workspace),
    topic: text(value.topic),
    kind: factKind(value),
    markdown: typeof value.markdown === "string" ? value.markdown : "",
    turnStart: turn(source.turnStart),
    turnEnd: turn(source.turnEnd),
    origin: factOrigin(value),
    createdAt: annotation.createdAt,
    updatedAt: annotation.updatedAt,
  };
}
