import { IsBoolean, IsString, Matches, MaxLength, MinLength } from "class-validator";

/**
 * Mirrors the device sign-in schemas in contracts/openapi.yaml.
 *
 * The client name is shown to the person approving, so control characters are
 * refused: a name carrying a line break or an escape sequence could dress
 * itself up as something it is not.
 */
export class StartDeviceAuthorizationDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @Matches(/^[^\p{Cc}]*\S[^\p{Cc}]*$/u, { message: "clientName must be printable text" })
  clientName!: string;
}

export class DecideDeviceAuthorizationDto {
  @IsString()
  @MaxLength(32)
  userCode!: string;

  @IsBoolean()
  approve!: boolean;
}

export class RedeemDeviceCodeDto {
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  deviceCode!: string;
}
