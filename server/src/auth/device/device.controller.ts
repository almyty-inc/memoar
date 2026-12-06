import { Body, Controller, Get, HttpCode, Param, Post } from "@nestjs/common";

import type { TenantContext } from "../../archive-store.js";
import { DEVICE_LIMIT, Throttle } from "../../rate-limit.js";
import type { AuthSession } from "../auth.service.js";
import { Public, RequireScopes, Tenant } from "../decorators.js";
import { DecideDeviceAuthorizationDto, RedeemDeviceCodeDto, StartDeviceAuthorizationDto } from "./device.dto.js";
import { DeviceAuthorizationService, type DeviceRequestView, type DeviceStart } from "./device.service.js";

/** Browser sign-in for the CLI. See DeviceAuthorizationService. */
@Controller("auth/device")
export class DeviceAuthorizationController {
  constructor(private readonly devices: DeviceAuthorizationService) {}

  /** Unauthenticated, and every call writes a row, so every call counts against the caller. */
  @Public()
  @Post()
  @Throttle(DEVICE_LIMIT)
  start(@Body() body: StartDeviceAuthorizationDto): Promise<DeviceStart> {
    return this.devices.start(body.clientName);
  }

  /**
   * Unauthenticated: the device code is the credential. Polled every few
   * seconds, so it draws on the ordinary budget, which a polite client stays
   * far inside.
   */
  @Public()
  @Post("token")
  @HttpCode(200)
  token(@Body() body: RedeemDeviceCodeDto): Promise<AuthSession> {
    return this.devices.redeem(body.deviceCode);
  }

  /**
   * No scope at the guard: the service asks for a browser session, which
   * holds every scope there is, and says so in words an API key holder can
   * act on rather than naming a scope.
   */
  @Post("approve")
  @HttpCode(204)
  @RequireScopes()
  decide(@Tenant() context: TenantContext, @Body() body: DecideDeviceAuthorizationDto): Promise<void> {
    return this.devices.decide(context, body.userCode, body.approve);
  }

  @Get(":userCode")
  @RequireScopes()
  describe(@Tenant() context: TenantContext, @Param("userCode") userCode: string): Promise<DeviceRequestView> {
    return this.devices.describe(context, userCode);
  }
}
