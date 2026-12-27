import { closeSync, openSync, writeSync } from "node:fs";
import { syntheticUuid } from "./claude-transcript.js";

/**
 * Synthetic Claude Code and Codex transcripts of any size, written to a file.
 *
 * The real transcripts this was built for are 377 MB and 548 MB. Held in
 * memory, a generator that size would measure itself instead of the code
 * under test, so lines go to disk in 4 MiB batches and nothing larger than one
 * batch is ever alive. Every line is made of generated words. Nothing came
 * from a real session.
 */
export interface LargeTranscriptOptions {
  /** Roughly how large the file should be. The writer stops at the first line past it. */
  targetBytes: number;
  seed?: string;
  /** Bytes of tool output per ordinary result. */
  toolOutputBytes?: number;
  /** Every this many exchanges one result is `hugeOutputBytes` long instead, like a `cat` of a lockfile. */
  hugeEvery?: number;
  hugeOutputBytes?: number;
}

const WORDS = ["archive", "session", "parser", "worker", "queue", "turn", "block", "index", "migration", "tenant", "search", "build", "deploy", "review", "commit", "branch", "schema", "fixture", "budget", "latency"];

function words(count: number, offset: number): string {
  const out: string[] = [];
  for (let index = 0; index < count; index += 1) out.push(WORDS[(index * 7 + offset) % WORDS.length]!);
  return out.join(" ");
}

/** Appends lines to a file through one reused buffer. */
class LineWriter {
  private readonly fd: number;
  private pending: string[] = [];
  private pendingBytes = 0;
  written = 0;

  constructor(path: string) { this.fd = openSync(path, "w"); }

  line(text: string): void {
    this.pending.push(text, "\n");
    this.pendingBytes += text.length + 1;
    this.written += text.length + 1;
    if (this.pendingBytes >= 4 * 1024 * 1024) this.flush();
  }

  flush(): void {
    if (this.pending.length) writeSync(this.fd, this.pending.join(""));
    this.pending = [];
    this.pendingBytes = 0;
  }

  close(): number {
    this.flush();
    closeSync(this.fd);
    return this.written;
  }
}

/** A credential-shaped string, assembled so no literal key sits in the source. */
export function syntheticKey(index: number): string {
  return ["sk", "live", `synthetic${String(index).padStart(15, "0")}`].join("_");
}

interface Shape { seed: string; outputBytes: number; hugeEvery: number; hugeBytes: number; output: string; huge: string }

function shapeOf(options: LargeTranscriptOptions): Shape {
  const outputBytes = options.toolOutputBytes ?? 16_000;
  const hugeBytes = options.hugeOutputBytes ?? 4 * 1024 * 1024;
  return {
    seed: options.seed ?? "large",
    outputBytes,
    hugeEvery: options.hugeEvery ?? 500,
    hugeBytes,
    output: words(Math.ceil(outputBytes / 6) + 40, 3),
    huge: words(Math.ceil(hugeBytes / 6) + 40, 5),
  };
}

function resultText(shape: Shape, exchange: number, call: number): string {
  if (call === 0 && exchange > 0 && exchange % shape.hugeEvery === 0) return shape.huge.slice(0, shape.hugeBytes);
  const start = (exchange * 13 + call * 7) % 40;
  const text = shape.output.slice(start, start + shape.outputBytes);
  // One credential every thousand exchanges, so the scan has something to find.
  return call === 1 && exchange % 1000 === 0 ? `${text} token=${syntheticKey(exchange)}` : text;
}

/**
 * A Claude Code transcript: prompts, assistant lines calling tools, results,
 * and the bookkeeping lines Claude Code writes between them. Returns its size.
 */
export function writeLargeClaudeTranscript(path: string, options: LargeTranscriptOptions): number {
  const shape = shapeOf(options);
  const sessionId = syntheticUuid(`${shape.seed}:session`);
  const out = new LineWriter(path);
  let parent: string | null = null;
  let ordinal = 0;
  const push = (type: "user" | "assistant", message: Record<string, unknown>): void => {
    const uuid = syntheticUuid(`${shape.seed}:turn:${ordinal}`);
    out.line(JSON.stringify({
      parentUuid: parent, isSidechain: false, userType: "external", cwd: "/workspace/synthetic", sessionId,
      version: "2.0.0", gitBranch: "main", type, uuid,
      timestamp: new Date(Date.UTC(2026, 10, 25, 9, 0, 0) + ordinal * 1000).toISOString(),
      message,
    }));
    parent = uuid;
    ordinal += 1;
  };
  out.line(JSON.stringify({ type: "custom-title", customTitle: "Synthetic large session", sessionId }));
  for (let exchange = 0; out.written < options.targetBytes; exchange += 1) {
    push("user", { role: "user", content: [{ type: "text", text: `Step ${exchange}: ${words(30, exchange)}` }] });
    if (exchange % 50 === 0) {
      out.line(JSON.stringify({ type: "file-history-snapshot", messageId: syntheticUuid(`${shape.seed}:snap:${exchange}`), snapshot: { trackedFileBackups: {}, timestamp: "2026-11-25T09:00:00.000Z" } }));
    }
    for (let call = 0; call < 3 && out.written < options.targetBytes; call += 1) {
      const callId = `toolu_${shape.seed}_${exchange}_${call}`;
      const messageId = `msg_${shape.seed}_${exchange}_${call}`;
      push("assistant", {
        id: messageId, role: "assistant", model: "claude-synthetic",
        content: [{ type: "text", text: `Checking ${words(12, exchange + call)}` }],
        usage: { input_tokens: 1200, output_tokens: 40 },
      });
      push("assistant", {
        id: messageId, role: "assistant", model: "claude-synthetic",
        content: [{ type: "tool_use", id: callId, name: "Bash", input: { command: `grep -rn ${WORDS[call]} src`, description: words(6, call) } }],
        usage: { input_tokens: 1200, output_tokens: 80 },
      });
      push("user", { role: "user", content: [{ type: "tool_result", tool_use_id: callId, content: resultText(shape, exchange, call) }] });
    }
  }
  return out.close();
}

/**
 * A Codex rollout: session_meta, then per exchange a turn_context, the prompt,
 * reasoning, tool calls with their output, token counts and the reply.
 */
export function writeLargeCodexRollout(path: string, options: LargeTranscriptOptions): number {
  const shape = shapeOf(options);
  const out = new LineWriter(path);
  let second = 0;
  const line = (type: string, payload: Record<string, unknown>): void => {
    out.line(JSON.stringify({ timestamp: new Date(Date.UTC(2026, 10, 25, 9, 0, 0) + (second += 1) * 1000).toISOString(), type, payload }));
  };
  line("session_meta", { id: syntheticUuid(`${shape.seed}:rollout`), cwd: "/workspace/synthetic", originator: "codex_cli_rs", cli_version: "0.80.0" });
  let total = 0;
  for (let exchange = 0; out.written < options.targetBytes; exchange += 1) {
    line("turn_context", { cwd: "/workspace/synthetic", model: "gpt-synthetic" });
    line("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: `Step ${exchange}: ${words(30, exchange)}` }] });
    line("response_item", { type: "reasoning", summary: [{ type: "summary_text", text: words(20, exchange) }] });
    for (let call = 0; call < 3 && out.written < options.targetBytes; call += 1) {
      const callId = `call_${shape.seed}_${exchange}_${call}`;
      line("response_item", { type: "function_call", name: "shell", call_id: callId, arguments: JSON.stringify({ command: ["rg", WORDS[call]] }) });
      line("response_item", { type: "function_call_output", call_id: callId, output: resultText(shape, exchange, call) });
      total += 1300;
      line("event_msg", { type: "token_count", info: { last_token_usage: { input_tokens: 1200, output_tokens: 100 }, total_token_usage: { input_tokens: total, output_tokens: total } } });
    }
    line("response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: `Done ${words(16, exchange)}` }] });
  }
  return out.close();
}
