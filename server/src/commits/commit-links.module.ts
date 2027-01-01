import { Module } from "@nestjs/common";
import { CommitLinksController } from "./commit-links.controller.js";
import { CommitLinksService } from "./commit-links.service.js";

@Module({
  controllers: [CommitLinksController],
  providers: [CommitLinksService],
  exports: [CommitLinksService],
})
export class CommitLinksModule {}
