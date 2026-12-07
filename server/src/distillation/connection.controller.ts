// The routes that ask a provider something before its settings are saved.

import { Body, Controller, HttpCode, Post } from "@nestjs/common";
import type { TenantContext } from "../archive-store.js";
import { Tenant } from "../auth.js";
import { DistillationConnectionDto, DistillationTestDto } from "./connection.dto.js";
import { DistillationConnectionService } from "./connection.service.js";

@Controller("distillation")
export class DistillationConnectionController {
  constructor(private readonly connection: DistillationConnectionService) {}

  @Post("models")
  @HttpCode(200)
  models(@Tenant() context: TenantContext, @Body() body: DistillationConnectionDto) {
    return this.connection.listModels(context, body);
  }

  @Post("test")
  @HttpCode(200)
  test(@Tenant() context: TenantContext, @Body() body: DistillationTestDto) {
    return this.connection.test(context, body);
  }
}
