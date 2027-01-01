import { Type } from "class-transformer";
import {
  ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested,
} from "class-validator";
import { SCOPE_TIERS, type ScopeTier } from "./scope.js";

const BOOLEAN_TEXT = ["true", "false"] as const;

export class ListRecallCandidatesQueryDto {
  @IsString() @MinLength(1) @MaxLength(4096)
  workspace!: string;

  @IsOptional() @IsIn(SCOPE_TIERS)
  scope?: ScopeTier;

  @IsOptional() @IsString() @MaxLength(200)
  cursor?: string;

  @IsOptional() @Matches(/^[1-9]\d{0,2}$/u)
  limit?: string;

  @IsOptional() @IsIn(BOOLEAN_TEXT)
  includeStale?: (typeof BOOLEAN_TEXT)[number];
}

export class ListRecallEventsQueryDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(4096)
  workspace?: string;

  @IsOptional() @IsIn(BOOLEAN_TEXT)
  fired?: (typeof BOOLEAN_TEXT)[number];

  @IsOptional() @IsString() @MaxLength(200)
  cursor?: string;

  @IsOptional() @Matches(/^[1-9]\d{0,2}$/u)
  limit?: string;
}

export class RecallDeciderDto {
  @IsString() @MinLength(1) @MaxLength(100)
  mechanism!: string;

  @IsString() @MinLength(1) @MaxLength(300)
  modelRevision!: string;

  @IsString() @MinLength(1) @MaxLength(100)
  promptHash!: string;
}

export class RecallEventItemDto {
  @IsUUID()
  candidateId!: string;

  @IsString() @MaxLength(40)
  role!: string;

  @IsNumber() @Min(0) @Max(1)
  score!: number;

  @IsBoolean()
  injected!: boolean;

  @IsInt() @Min(0)
  tokens!: number;

  @IsIn(SCOPE_TIERS)
  tier!: ScopeTier;
}

export class RecallCacheDto {
  @IsOptional() @IsInt() @Min(0)
  readTokens?: number;

  @IsOptional() @IsInt() @Min(0)
  writeTokens?: number;
}

export class CreateRecallEventDto {
  @IsUUID()
  machineId!: string;

  @IsString() @MinLength(1) @MaxLength(100)
  agent!: string;

  @IsString() @MinLength(1) @MaxLength(4096)
  workspace!: string;

  @IsOptional() @IsString() @MaxLength(500)
  branch?: string | null;

  @Matches(/^[0-9a-f]{64}$/u)
  cueHash!: string;

  @IsBoolean()
  fired!: boolean;

  @IsOptional() @IsIn(["nothing_relevant", "secret_shaped_prompt", "budget_exhausted", "disabled", "error"])
  abstain?: string | null;

  @IsOptional() @IsIn(SCOPE_TIERS)
  firedTier?: ScopeTier | null;

  @IsArray() @ArrayMaxSize(3) @IsIn(SCOPE_TIERS, { each: true })
  triedTiers!: ScopeTier[];

  @IsOptional() @IsIn(SCOPE_TIERS)
  requestedScope?: ScopeTier | null;

  @IsObject() @ValidateNested() @Type(() => RecallDeciderDto)
  decider!: RecallDeciderDto;

  @IsArray() @ArrayMaxSize(32) @ValidateNested({ each: true }) @Type(() => RecallEventItemDto)
  items!: RecallEventItemDto[];

  @IsInt() @Min(0)
  injectedTokens!: number;

  @IsInt() @Min(0)
  latencyMs!: number;

  @IsOptional() @IsObject() @ValidateNested() @Type(() => RecallCacheDto)
  cache?: RecallCacheDto | null;
}

export class RecallFeedbackDto {
  @IsIn(["useful", "not_relevant"])
  verdict!: "useful" | "not_relevant";

  @IsOptional() @IsUUID()
  candidateId?: string;
}
