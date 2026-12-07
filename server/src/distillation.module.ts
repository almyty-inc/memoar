import { Module } from "@nestjs/common";
import { DistillationController, DistillationService } from "./distillation.js";
import { DistillationProposalsService } from "./distillation-proposals.service.js";
import { DistillationConnectionController } from "./distillation/connection.controller.js";
import { DistillationConnectionService } from "./distillation/connection.service.js";

@Module({
  controllers: [DistillationController, DistillationConnectionController],
  providers: [DistillationService, DistillationProposalsService, DistillationConnectionService],
  exports: [DistillationService],
})
export class DistillationModule {}
