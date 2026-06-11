import { Type } from "class-transformer";
import { IsNotEmpty, IsObject, IsOptional, IsString, MaxLength } from "class-validator";

export class CreateConsultationDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  providerCode!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  municipalRegistration!: string;

  @IsOptional()
  @IsObject()
  @Type(() => Object)
  metadata?: Record<string, unknown>;
}
