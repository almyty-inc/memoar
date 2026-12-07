import { CONTRACT_VERSION, type ContentBlock, type Turn } from "../libs/canonical/src/generated.js";
import type { ArchivedSession } from "./archive-store.js";

// The HTML export of a session. Moved out of sessions.ts, which was over the
// file-size rule.

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function renderBlock(block: ContentBlock): string {
  switch (block.kind) {
    case "text":
      return `<div class="block text">${escapeHtml(block.text ?? "")}</div>`;
    case "thinking":
      return `<details class="block thinking"><summary>Thinking</summary><pre>${escapeHtml(block.text ?? "")}</pre></details>`;
    case "tool_call":
      return `<details class="block tool"><summary>Tool call: ${escapeHtml(block.name ?? "unknown")}</summary><pre>${escapeHtml(JSON.stringify(block.data ?? {}, null, 2))}</pre></details>`;
    case "tool_result":
      return `<details class="block tool"><summary>Tool result${block.callId ? ` (${escapeHtml(block.callId)})` : ""}</summary><pre>${escapeHtml(block.text ?? JSON.stringify(block.data ?? {}, null, 2))}</pre></details>`;
    case "diff":
      return `<pre class="block diff">${escapeHtml(block.text ?? "")}</pre>`;
    case "error":
      return `<pre class="block error">${escapeHtml(block.text ?? "")}</pre>`;
    default:
      return `<pre class="block other">${escapeHtml(block.text ?? JSON.stringify(block.data ?? {}, null, 2))}</pre>`;
  }
}

function renderTurn(turn: Turn): string {
  return [
    `<article class="turn ${escapeHtml(turn.role)}">`,
    `<header><span class="role">${escapeHtml(turn.role)}</span><time>${escapeHtml(turn.createdAt)}</time></header>`,
    ...turn.blocks.map(renderBlock),
    "</article>",
  ].join("\n");
}

export function renderSessionHtml(session: ArchivedSession): string {
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(session.title)}</title>`,
    "<style>",
    "body{font-family:ui-sans-serif,system-ui,sans-serif;max-width:52rem;margin:2rem auto;padding:0 1rem;background:#101014;color:#e8e8ec}",
    "header.session{border-bottom:1px solid #33333c;padding-bottom:1rem;margin-bottom:1.5rem}",
    ".meta{color:#9a9aa5;font-size:.85rem}",
    ".turn{border:1px solid #26262e;border-radius:8px;padding:.75rem 1rem;margin:1rem 0}",
    ".turn>header{display:flex;justify-content:space-between;color:#9a9aa5;font-size:.8rem;margin-bottom:.5rem}",
    ".turn.user{border-color:#3a4a6b}",
    ".block{margin:.5rem 0;white-space:pre-wrap;word-break:break-word}",
    "pre{overflow-x:auto;background:#16161c;padding:.5rem;border-radius:6px}",
    "details>summary{cursor:pointer;color:#9a9aa5}",
    "</style>",
    "</head>",
    "<body>",
    '<header class="session">',
    `<h1>${escapeHtml(session.title)}</h1>`,
    `<p class="meta">${escapeHtml(session.source.tool)} · ${escapeHtml(session.workspace.path)} · ${escapeHtml(session.updatedAt)} · exported from Memoar (contract ${escapeHtml(CONTRACT_VERSION)})</p>`,
    "</header>",
    ...session.turns.map(renderTurn),
    "</body>",
    "</html>",
  ].join("\n");
}
