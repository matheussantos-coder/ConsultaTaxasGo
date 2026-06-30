import { IsBoolean, IsOptional, IsString } from "class-validator";

export class RunOperationConsultationDto {
  @IsString()
  providerCode!: string;

  @IsOptional()
  @IsBoolean()
  sendEmail?: boolean;

  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @IsOptional()
  @IsBoolean()
  force?: boolean;
}
