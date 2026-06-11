import { Type } from "class-transformer";
import { IsNotEmpty, IsObject, IsOptional, IsString, MaxLength } from "class-validator";

export class CreateClientProviderAccountDto {
  @IsString()
  @IsNotEmpty()
  providerId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  municipalRegistration!: string;

  @IsOptional()
  @IsString()
  taxpayerId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  externalAccountRef?: string;

  @IsOptional()
  @IsObject()
  @Type(() => Object)
  metadata?: Record<string, unknown>;
}
