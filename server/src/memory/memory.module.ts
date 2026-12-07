import { Module } from "@nestjs/common";
import { AuthModule } from "../auth.module.js";
import { MemoryConversionService } from "./memory-conversion.service.js";
import { MemoryFactsController } from "./memory-facts.controller.js";
import { MemoryFactsService } from "./memory-facts.service.js";
import { MemoryController } from "./memory.controller.js";
import { MemoryService } from "./memory.service.js";

@Module({
  // For AnnotationAuthors: a fact saved by hand names who saved it.
  imports: [AuthModule],
  // Facts first: `/memory/facts` must be routed before `/memory/:documentId`.
  controllers: [MemoryFactsController, MemoryController],
  providers: [MemoryService, MemoryConversionService, MemoryFactsService],
  exports: [MemoryService, MemoryConversionService, MemoryFactsService],
})
export class MemoryModule {}
