import { Module } from "@nestjs/common";
import { DataSource } from "typeorm";

import { AuthModule } from "../../auth.module.js";
import { DeviceAuthorizationController } from "./device.controller.js";
import { DEVICE_CLOCK, DeviceAuthorizationService, type Clock } from "./device.service.js";
import {
  DEVICE_AUTHORIZATION_STORE, MemoryDeviceAuthorizationStore, PostgresDeviceAuthorizationStore, type DeviceAuthorizationStore,
} from "./device-store.js";

/** Browser sign-in for the CLI: the OAuth 2.0 device authorization grant. */
@Module({
  imports: [AuthModule],
  controllers: [DeviceAuthorizationController],
  providers: [
    DeviceAuthorizationService,
    {
      provide: DEVICE_AUTHORIZATION_STORE,
      inject: [DataSource],
      useFactory: (dataSource: DataSource | null): DeviceAuthorizationStore =>
        dataSource ? new PostgresDeviceAuthorizationStore(dataSource) : new MemoryDeviceAuthorizationStore(),
    },
    { provide: DEVICE_CLOCK, useValue: (() => new Date()) satisfies Clock },
  ],
})
export class DeviceAuthorizationModule {}
