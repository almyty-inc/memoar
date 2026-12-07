import { Module } from "@nestjs/common";
import { DataSource } from "typeorm";
import { PublicSessionController, PublicShareOwnerController } from "./public-share.controller.js";
import { PostgresPublicShareStore } from "./public-share.postgres.js";
import { PublicShareService } from "./public-share.service.js";
import { MemoryPublicShareStore, PUBLIC_SHARE_STORE, type PublicShareStore } from "./public-share.store.js";

/** Public session pages: a snapshot anyone with the link can read, signed out. */
@Module({
  controllers: [PublicShareOwnerController, PublicSessionController],
  providers: [
    PublicShareService,
    {
      provide: PUBLIC_SHARE_STORE,
      inject: [DataSource],
      useFactory: (dataSource: DataSource | null): PublicShareStore =>
        dataSource ? new PostgresPublicShareStore(dataSource) : new MemoryPublicShareStore(),
    },
  ],
})
export class PublicShareModule {}
