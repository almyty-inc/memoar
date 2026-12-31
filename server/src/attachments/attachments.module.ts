import { PrivateFilesController } from "./private-files.controller.js";
import { Module } from "@nestjs/common";
import { SessionAttachmentsController } from "./session-attachments.controller.js";
import { SessionAttachmentsService } from "./session-attachments.service.js";

@Module({ controllers: [SessionAttachmentsController, PrivateFilesController], providers: [SessionAttachmentsService] })
export class AttachmentsModule {}
