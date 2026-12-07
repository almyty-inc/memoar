import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import type { TenantContext } from "../archive-store.js";
import { applyProjectPatch, type ProjectOverrideRecord, type ProjectPathRecord, type ProjectStore } from "../store/projects.js";
import { ARCHIVE_STORE } from "../tokens.js";
import { MAX_PROJECT_ALIASES, MAX_PROJECT_KEY_LENGTH, type PatchProjectDto } from "./projects.dto.js";

export interface ProjectOverrideResponse {
  key: string;
  displayName?: string;
  aliases: string[];
  hidden: boolean;
  updatedAt: string;
}

export interface ProjectListResponse {
  paths: ProjectPathRecord[];
  overrides: ProjectOverrideResponse[];
}

function overrideResponse(record: ProjectOverrideRecord): ProjectOverrideResponse {
  return {
    key: record.key,
    ...(record.displayName ? { displayName: record.displayName } : {}),
    aliases: record.aliases,
    hidden: record.hidden,
    updatedAt: record.updatedAt,
  };
}

function invalid(code: string, title: string, detail: string): BadRequestException {
  return new BadRequestException({ type: `https://memoar.dev/problems/${code.replaceAll("_", "-")}`, title, status: 400, code, detail });
}

@Injectable()
export class ProjectService {
  constructor(@Inject(ARCHIVE_STORE) private readonly store: ProjectStore) {}

  /** Paths as the archive holds them, and the corrections the web app applies to them. */
  async list(context: TenantContext): Promise<ProjectListResponse> {
    const [paths, overrides] = await Promise.all([
      this.store.listProjectPaths(context),
      this.store.listProjectOverrides(context),
    ]);
    return { paths, overrides: overrides.map(overrideResponse) };
  }

  async patch(context: TenantContext, key: string, body: PatchProjectDto): Promise<ProjectOverrideResponse> {
    if (key.length < 1 || key.length > MAX_PROJECT_KEY_LENGTH) {
      throw invalid("invalid_project_key", "Invalid project key", `key must be 1 to ${MAX_PROJECT_KEY_LENGTH} characters`);
    }
    const saved = await this.store.updateProjectOverride(context, key, (current) => {
      const next = applyProjectPatch(key, current, {
        ...(body.displayName !== undefined ? { displayName: body.displayName } : {}),
        ...(body.addAliases ? { addAliases: body.addAliases } : {}),
        ...(body.removeAliases ? { removeAliases: body.removeAliases } : {}),
        ...(typeof body.hidden === "boolean" ? { hidden: body.hidden } : {}),
      }, new Date());
      if (next.aliases.length > MAX_PROJECT_ALIASES) {
        throw invalid("too_many_aliases", "Too many aliases", `a project holds at most ${MAX_PROJECT_ALIASES} aliases, this change leaves ${next.aliases.length}`);
      }
      return next;
    });
    return overrideResponse(saved);
  }
}
