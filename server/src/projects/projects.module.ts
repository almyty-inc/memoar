import { Module } from "@nestjs/common";
import { ProjectController } from "./projects.controller.js";
import { ProjectService } from "./projects.service.js";

@Module({
  controllers: [ProjectController],
  providers: [ProjectService],
})
export class ProjectsModule {}
