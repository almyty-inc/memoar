import { IsInt, IsOptional, Min } from "class-validator";

/** Which turns to read. Both left out means the whole session. */
export class ProposeFactsDto {
  @IsOptional()
  @IsInt()
  @Min(0)
  turnStart?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  turnEnd?: number;
}
