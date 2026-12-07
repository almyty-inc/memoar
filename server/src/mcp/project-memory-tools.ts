import { Inject, Injectable } from "@nestjs/common";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { TenantContext } from "../archive-store.js";
import { DistillationService } from "../distillation.js";
import { parseToolArguments } from "./arguments.js";
import { ExportProjectMemoryDto, PROJECT_MEMORY_FORMATS } from "./project-memory-tools.dto.js";
import { toolNames, type McpToolGroup } from "./tool-group.js";

const DEFAULT_MAX_CHARS = 20_000;

/**
 * How many of a workspace's sessions `DistillationService.exportProjectMemory`
 * reads notes from — a literal `limit: 100` in that service, with no cursor and
 * no count of what it did not look at.
 *
 * Restated here because the description is what a model chooses this tool by,
 * and "the distilled notes for one workspace" is a completeness claim the
 * implementation does not make good on. Named rather than inlined so the two
 * are visibly the same number; if that service ever pages, this goes away.
 */
const EXPORT_SESSION_WINDOW = 100;

/**
 * The distilled project memory for a workspace, as an agent would paste it.
 *
 * This is the one distillation capability on MCP. Running distillation spends
 * the tenant's money against a BYOK provider under a monthly budget, and its
 * settings hold a sealed API key; both stay off the agent surface. Rendering
 * notes that have already been distilled reads `listSessions` and
 * `listAnnotations` and writes nothing, and it is precisely the thing an agent
 * starting work in a repository wants: what was already decided here.
 */
export const PROJECT_MEMORY_TOOLS: readonly Tool[] = [
  {
    name: "export_project_memory",
    description: `Render the facts saved for one workspace as CLAUDE.md- or AGENTS.md-style markdown, each cited to its source session and turn span. Facts are distilled, saved by a person in the web app, or saved by an agent with save_note. Reads existing facts; it does not run distillation. It gathers notes from the ${EXPORT_SESSION_WINDOW} most recent sessions of the workspace, so on an older workspace this is recent project memory rather than all of it, and noteCount counts what that window held.`,
    inputSchema: {
      type: "object",
      required: ["workspace"],
      properties: {
        workspace: { type: "string", maxLength: 4_096, description: "Exact workspace path, as list_sessions reports it." },
        format: { enum: [...PROJECT_MEMORY_FORMATS], description: "Heading dialect, default agents." },
        maxChars: { type: "integer", minimum: 200, maximum: 200_000, description: `Markdown budget, default ${DEFAULT_MAX_CHARS}.` },
      },
    },
  },
] as const;

const PROJECT_MEMORY_TOOL_NAMES = toolNames(PROJECT_MEMORY_TOOLS);

@Injectable()
export class McpProjectMemoryTools implements McpToolGroup {
  readonly tools = PROJECT_MEMORY_TOOLS;

  constructor(@Inject(DistillationService) private readonly distillation: DistillationService) {}

  handles(name: string): boolean {
    return PROJECT_MEMORY_TOOL_NAMES.has(name);
  }

  async call(context: TenantContext, _name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const request = parseToolArguments(ExportProjectMemoryDto, args);
    const maxChars = request.maxChars ?? DEFAULT_MAX_CHARS;
    const exported = await this.distillation.exportProjectMemory(context, request.workspace, request.format ?? "agents");
    const markdown = typeof exported.markdown === "string" ? exported.markdown : "";
    return {
      workspace: exported.workspace,
      format: exported.format,
      noteCount: exported.noteCount,
      markdown: markdown.slice(0, maxChars),
      truncated: markdown.length > maxChars,
    };
  }
}
