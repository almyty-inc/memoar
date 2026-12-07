import { ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsOptional, IsUUID } from "class-validator";

/** What the owner leaves out of the public page. Every field has a default. */
export class PublicShareOptionsDto {
  @IsOptional()
  @IsBoolean()
  hideThinking?: boolean;

  @IsOptional()
  @IsBoolean()
  hideToolOutputs?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10_000)
  @IsUUID("all", { each: true })
  hiddenTurnIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10_000)
  @IsUUID("all", { each: true })
  hiddenBlockIds?: string[];

  @IsOptional()
  @IsBoolean()
  allowIndexing?: boolean;
}

/** The page as it would be published. Nothing is stored. */
export class PreviewPublicShareDto extends PublicShareOptionsDto {
  @IsUUID()
  sessionId!: string;
}

export class PublishSessionDto extends PreviewPublicShareDto {
  @IsUUID()
  redactionReviewId!: string;

  @IsOptional()
  @IsDateString()
  expiresAt?: string | null;
}

/** A new snapshot of a published page, with the options it is taken with. */
export class RefreshPublicShareDto extends PublicShareOptionsDto {
  @IsUUID()
  redactionReviewId!: string;

  @IsOptional()
  @IsDateString()
  expiresAt?: string | null;
}
