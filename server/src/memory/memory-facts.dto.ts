import { IsIn, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min, MinLength } from "class-validator";
import { MEMORY_FACT_KINDS, type MemoryFactKind } from "./memory-fact.js";

export const AUTHOR_FILTERS = ["user", "api_key", "agent", "unknown"] as const;
export type AuthorFilter = (typeof AUTHOR_FILTERS)[number];

/** `GET /memory/facts`: every note, narrowed by project, agent or author. */
export class ListMemoryFactsQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  workspace?: string;

  /** The source tool of the cited session. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  agent?: string;

  @IsOptional()
  @IsIn(AUTHOR_FILTERS)
  authorKind?: AuthorFilter;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  authorId?: string;
}

/**
 * A fact a person writes down, cited to the session it came from.
 *
 * The session is required: a fact with no source is a claim nobody can check,
 * and the export agents read cites every fact to its session and turns.
 */
export class CreateMemoryFactDto {
  @IsUUID()
  sessionId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(20_000)
  markdown!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  topic?: string;

  @IsOptional()
  @IsIn(MEMORY_FACT_KINDS)
  kind?: MemoryFactKind;

  @IsOptional()
  @IsInt()
  @Min(0)
  turnStart?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  turnEnd?: number;
}

/** An edit to a fact. Fields left out stay as they are. */
export class UpdateMemoryFactDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(20_000)
  markdown?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  topic?: string;

  @IsOptional()
  @IsIn(MEMORY_FACT_KINDS)
  kind?: MemoryFactKind;
}
