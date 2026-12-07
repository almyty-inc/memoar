import { Module } from "@nestjs/common";
import { AuthModule } from "../auth.module.js";
import { AnnotationController } from "./annotations.controller.js";
import { AnnotationService } from "./annotations.service.js";

@Module({
  // For AnnotationAuthors: every annotation is stamped with who wrote it.
  imports: [AuthModule],
  controllers: [AnnotationController],
  providers: [AnnotationService],
  exports: [AnnotationService],
})
export class AnnotationsModule {}
