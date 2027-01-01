import { Type } from "class-transformer";
import {
  ArrayMaxSize, IsArray, IsDateString, IsIn, IsInt, IsObject, IsOptional, IsString, IsUrl, Matches, Max, MaxLength, Min,
  MinLength, ValidateNested,
} from "class-validator";

const FULL_SHA = /^[0-9a-f]{40}$/u;
const URL_OPTIONS = { protocols: ["http", "https"], require_protocol: true, require_tld: false };

export class CommitLineRangeDto {
  @IsInt()
  @Min(1)
  startLine!: number;

  @IsInt()
  @Min(1)
  endLine!: number;
}

export class CommitLinkFileDto {
  @IsString()
  @MinLength(1)
  @MaxLength(4_096)
  path!: string;

  @IsArray()
  @ArrayMaxSize(1_000)
  @ValidateNested({ each: true })
  @Type(() => CommitLineRangeDto)
  ranges!: CommitLineRangeDto[];
}

export class CommitLinkUploadItemDto {
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  tool!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(512)
  nativeSessionId!: string;

  @Matches(FULL_SHA, { message: "commitSha must be a full lowercase commit id" })
  commitSha!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2_048)
  repository?: string;

  @IsDateString()
  committedAt!: string;

  @IsOptional()
  @IsDateString()
  turnsFrom?: string;

  @IsOptional()
  @IsDateString()
  turnsTo?: string;

  @IsArray()
  @ArrayMaxSize(1_000)
  @ValidateNested({ each: true })
  @Type(() => CommitLinkFileDto)
  files!: CommitLinkFileDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUrl(URL_OPTIONS, { each: true })
  @MaxLength(2_048, { each: true })
  pullRequests?: string[];

  @IsIn(["detected", "trace-record", "checkpoint"])
  origin!: "detected" | "trace-record" | "checkpoint";

  @IsOptional()
  @IsObject()
  trace?: Record<string, unknown>;
}

export class CommitLinkUploadDto {
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => CommitLinkUploadItemDto)
  links!: CommitLinkUploadItemDto[];
}

/** `GET /commit-links` and the `sessions_for_commit` tool. */
export class CommitLinkQueryDto {
  @IsOptional()
  @Matches(/^[0-9a-fA-F]{7,40}$/u, { message: "commit must be a commit id or a prefix of at least 7 hex characters" })
  commit?: string;

  @IsOptional()
  @IsUrl(URL_OPTIONS)
  @MaxLength(2_048)
  pr?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2_048)
  repository?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
