import { Body, Controller, Get, Param, Patch } from "@nestjs/common";
import type { TenantContext } from "../archive-store.js";
import { Tenant } from "../auth.js";
import { PatchProjectDto } from "./projects.dto.js";
import { ProjectService, type ProjectListResponse, type ProjectOverrideResponse } from "./projects.service.js";

@Controller("projects")
export class ProjectController {
  constructor(private readonly projects: ProjectService) {}

  @Get()
  list(@Tenant() context: TenantContext): Promise<ProjectListResponse> {
    return this.projects.list(context);
  }

  /** The key arrives URL-encoded, and Express hands it over decoded. */
  @Patch(":key")
  patch(@Tenant() context: TenantContext, @Param("key") key: string, @Body() body: PatchProjectDto): Promise<ProjectOverrideResponse> {
    return this.projects.patch(context, key, body);
  }
}
