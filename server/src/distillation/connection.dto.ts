import { IsIn, IsOptional, IsString, IsUrl, MaxLength, MinLength, ValidateIf } from "class-validator";
import { DISTILLATION_PROVIDERS, type ConfiguredProviderName } from "./providers/catalog.js";

const CONFIGURED = DISTILLATION_PROVIDERS.filter((name) => name !== "none");

/**
 * A provider to ask, before it is saved: for its model list, or for a test
 * request. A POST body because it can carry a key.
 */
export class DistillationConnectionDto {
  @IsIn(CONFIGURED)
  provider!: ConfiguredProviderName;

  @ValidateIf((_object, value) => value !== null && value !== undefined)
  @IsUrl({ protocols: ["http", "https"], require_protocol: true, require_tld: false })
  @MaxLength(500)
  baseUrl?: string | null;

  /** Absent means the stored key, when the provider is the stored one. */
  @ValidateIf((_object, value) => value !== null && value !== undefined)
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  apiKey?: string | null;
}

export class DistillationTestDto extends DistillationConnectionDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  model?: string | null;
}
