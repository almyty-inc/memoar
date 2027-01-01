import { Type } from "class-transformer";
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, IsUrl, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from "class-validator";
import { DISTILLATION_PROVIDERS, type DistillationProviderName } from "./distillation/providers/catalog.js";

export class RedactionSettingsDto {
  @IsOptional()
  @IsBoolean()
  secretScan?: boolean;

  @IsOptional()
  @IsBoolean()
  pathScan?: boolean;

  @IsOptional()
  @IsBoolean()
  emailScan?: boolean;

  /**
   * Each one is compiled and run against every block of every shared session,
   * so length is bounded as well as count: a pattern nobody could have written
   * by hand is a way to make one tenant's share link expensive for everyone.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  @MaxLength(500, { each: true })
  customPatterns?: string[];
}

export class RetentionSettingsDto {
  @IsOptional()
  @IsIn(["indefinite", "days"])
  policy?: "indefinite" | "days";

  @IsOptional()
  @IsInt()
  @Min(1)
  days?: number;

  @IsOptional()
  @IsBoolean()
  exemptCollected?: boolean;
}

export class UpdateSettingsDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => RedactionSettingsDto)
  redaction?: RedactionSettingsDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => RetentionSettingsDto)
  retention?: RetentionSettingsDto;

  /** Validated field by field in the service, which names every problem it finds. */
  @IsOptional()
  @IsObject()
  recall?: Record<string, unknown>;
}

export class UpdateDistillationSettingsDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsIn(DISTILLATION_PROVIDERS)
  provider?: DistillationProviderName;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  model?: string | null;

  /**
   * Where requests go. Absent leaves it as stored, null means the provider's
   * preset address, and a string replaces it.
   */
  @ValidateIf((_object, value) => value !== null && value !== undefined)
  @IsUrl({ protocols: ["http", "https"], require_protocol: true, require_tld: false })
  @MaxLength(500)
  baseUrl?: string | null;

  /**
   * The account's own provider key.
   *
   * Three states, and they are deliberately not two: absent leaves the stored
   * credential exactly as it was, `null` clears it, and a string replaces it.
   * Collapsing absent and null would mean every settings update that did not
   * resend the key silently deleted it.
   *
   * `ValidateIf` rather than `IsOptional`, because `IsOptional` skips
   * validation for null as well as undefined and would make the two the same
   * again at the one place the difference matters.
   */
  @ValidateIf((_object, value) => value !== null && value !== undefined)
  @IsString()
  @MinLength(8)
  @MaxLength(500)
  apiKey?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  monthlyBudgetCents?: number;
}

/**
 * The workspace a project-memory export is for.
 *
 * Taken straight from the query string before, so an absent `workspace` reached
 * the service as `undefined` and an unknown `format` was whatever text arrived
 * even though the parameter was typed as a union.
 */
export class ExportProjectMemoryQueryDto {
  @IsString()
  @MinLength(1)
  @MaxLength(4_096)
  workspace!: string;

  @IsOptional()
  @IsIn(["claude", "agents"])
  format?: "claude" | "agents";
}
