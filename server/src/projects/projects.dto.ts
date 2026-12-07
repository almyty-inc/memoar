import { Transform } from "class-transformer";
import { ArrayMaxSize, IsArray, IsBoolean, IsOptional, IsString, MaxLength, MinLength } from "class-validator";

/** The most aliases one project may hold, after a patch is applied. */
export const MAX_PROJECT_ALIASES = 200;
/** Longest key a client may choose. */
export const MAX_PROJECT_KEY_LENGTH = 512;

function trimmed({ value }: { value: unknown }): unknown {
  return typeof value === "string" ? value.trim() : value;
}

/**
 * A partial change to one project override. A field left out keeps its value.
 * `displayName: null` clears the name.
 */
export class PatchProjectDto {
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  displayName?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_PROJECT_ALIASES)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(1024, { each: true })
  addAliases?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_PROJECT_ALIASES)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(1024, { each: true })
  removeAliases?: string[];

  @IsOptional()
  @IsBoolean()
  hidden?: boolean;
}
