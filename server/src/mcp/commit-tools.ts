import { Inject, Injectable, BadRequestException } from "@nestjs/common";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { TenantContext } from "../archive-store.js";
import { CommitLinkQueryDto } from "../commits/commit-links.dto.js";
import { CommitLinksService } from "../commits/commit-links.service.js";
import { parseToolArguments } from "./arguments.js";
import { toolNames, type McpToolGroup } from "./tool-group.js";

export const COMMIT_TOOLS: readonly Tool[] = [
  {
    name: "sessions_for_commit",
    description: "Find the sessions that produced a git commit or the commits of a pull request. Give a commit id (7 to 40 hex characters) or a pull request URL. Each item has the link (files, line ranges, turn range) and the session summary; read the turns with get_excerpt.",
    inputSchema: {
      type: "object",
      properties: {
        commit: { type: "string", pattern: "^[0-9a-fA-F]{7,40}$", description: "A commit id or a prefix of at least 7 characters." },
        pr: { type: "string", format: "uri", description: "A pull request or merge request URL." },
        repository: { type: "string", description: "Narrow to one repository, as https://host/owner/repo." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Most links to return, default 30." },
      },
    },
  },
] as const;

const COMMIT_TOOL_NAMES = toolNames(COMMIT_TOOLS);

/** Commit linkage over MCP, with the reads `GET /commit-links` has. */
@Injectable()
export class McpCommitTools implements McpToolGroup {
  readonly tools = COMMIT_TOOLS;

  constructor(@Inject(CommitLinksService) private readonly links: CommitLinksService) {}

  handles(name: string): boolean {
    return COMMIT_TOOL_NAMES.has(name);
  }

  async call(context: TenantContext, _name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const query = parseToolArguments(CommitLinkQueryDto, args);
    try {
      return await this.links.find(context, query);
    } catch (error) {
      if (error instanceof BadRequestException) throw new Error(`invalid_arguments:commit,pr (${error.message})`);
      throw error;
    }
  }
}
