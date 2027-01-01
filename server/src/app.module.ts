import { Module } from "@nestjs/common";
import { APP_FILTER, APP_INTERCEPTOR } from "@nestjs/core";
import { AnnotationsModule } from "./annotations/annotations.module.js";
import { MemoryModule } from "./memory/memory.module.js";
import { AuthModule } from "./auth.module.js";
import { DeviceAuthorizationModule } from "./auth/device/device.module.js";
import { CollectionsModule } from "./collections/collections.module.js";
import { CommitLinksModule } from "./commits/commit-links.module.js";
import { ProjectsModule } from "./projects/projects.module.js";
import { ConvertModule } from "./convert.module.js";
import { DistillationModule } from "./distillation.module.js";
import { AttachmentsModule } from "./attachments/attachments.module.js";
import { CapabilitiesController } from "./capabilities.controller.js";
import { HealthController } from "./health.controller.js";
import { InfrastructureModule } from "./infrastructure.module.js";
import { IngestModule } from "./ingest.module.js";
import { MachinesModule } from "./machines.module.js";
import { McpModule } from "./mcp.module.js";
import { McpOAuthModule } from "./mcp-oauth/mcp-oauth.module.js";
import { MetricsInterceptor } from "./metrics/metrics.interceptor.js";
import { MetricsModule } from "./metrics/metrics.module.js";
import { ErrorsModule } from "./errors/errors.module.js";
import { ProblemFilter, RequestLogInterceptor } from "./observability.js";
import { OpenApiController } from "./openapi.js";
import { SearchModule } from "./search.module.js";
import { SessionsModule } from "./sessions.module.js";
import { SettingsModule } from "./settings.module.js";
import { RecallModule } from "./recall/recall.module.js";
import { SharingModule } from "./sharing/sharing.module.js";
import { PublicShareModule } from "./public-shares/public-share.module.js";
import { TeamsModule } from "./teams.module.js";

/**
 * Composition root. Domain behavior lives in the imported modules; this file
 * only wires them together plus the two infrastructure-level endpoints.
 */
@Module({
  imports: [
    InfrastructureModule,
    AuthModule,
    DeviceAuthorizationModule,
    SessionsModule,
    AttachmentsModule,
    SearchModule,
    AnnotationsModule,
    MemoryModule,
    CollectionsModule,
    ProjectsModule,
    SharingModule,
    PublicShareModule,
    SettingsModule,
    RecallModule,
    TeamsModule,
    MachinesModule,
    IngestModule,
    CommitLinksModule,
    ConvertModule,
    McpModule,
    McpOAuthModule,
    DistillationModule,
    MetricsModule,
    ErrorsModule,
  ],
  controllers: [CapabilitiesController, HealthController, OpenApiController],
  providers: [
    // Every request gets an id and one structured line; every failure gets the
    // problem document the contract describes, carrying that id.
    { provide: APP_INTERCEPTOR, useClass: RequestLogInterceptor },
    // Counted as well as logged: the log says what happened to one request, the
    // metric says what is happening to all of them.
    { provide: APP_INTERCEPTOR, useClass: MetricsInterceptor },
    { provide: APP_FILTER, useClass: ProblemFilter },
  ],
})
export class AppModule {}

export { HealthController };
