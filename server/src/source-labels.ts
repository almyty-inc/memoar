/**
 * What each source is called.
 *
 * The tools. own names, the same ones the capture agent.s connector table uses,
 * plus the import-only formats, which are named for what the file is. Never
 * title-cased from an id: that produces "Kilo" and "Antigravity Cli".
 */
const LABELS: Readonly<Record<string, string>> = {
  "claude-code": "Claude Code",
  codex: "Codex CLI",
  "antigravity-cli": "Antigravity CLI",
  "gemini-cli": "Gemini CLI",
  "grok-cli": "Grok CLI",
  "mistral-vibe": "Mistral Vibe",
  "qwen-code": "Qwen Code",
  "kimi-cli": "Kimi CLI",
  "qoder": "Qoder IDE",
  "qoder-cli": "Qoder CLI",
  "codebuddy": "CodeBuddy Code",
  "trae": "TRAE IDE",
  "kimi-code": "Kimi Code",
  "deepseek-harness": "DeepSeek Harness",
  cursor: "Cursor",
  opencode: "OpenCode",
  copilot: "GitHub Copilot",
  goose: "Goose",
  crush: "Crush",
  roo: "Roo Code",
  kilo: "Kilo Code",
  zed: "Zed",
  "canonical-bundle": "Canonical bundle",
  "cass-export": "CASS export",
  "chatgpt-export": "ChatGPT export",
  "chatgpt-web": "ChatGPT",
  "claude-web": "Claude",
  "perplexity-web": "Perplexity",
  "grok-web": "Grok",
  "lechat-web": "Le Chat",
  "deepseek-web": "DeepSeek",
  "qwen-web": "Qwen",
  "kimi-web": "Kimi",
  "zai-web": "Z.ai",
  "gemini-web": "Gemini",
  "copilot-web": "Microsoft Copilot",
  "m365copilot-web": "Microsoft 365 Copilot",
};

/** The source's own name, or the id when it has none — never a guess. */
export function sourceLabel(source: string): string {
  return LABELS[source] ?? source;
}

export function knownSourceLabels(): readonly string[] {
  return Object.keys(LABELS);
}
