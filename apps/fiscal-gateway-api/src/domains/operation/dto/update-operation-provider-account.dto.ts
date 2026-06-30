import { Type } from "class-transformer";
import { IsBoolean, IsObject, IsOptional, IsString, MaxLength } from "class-validator";

export class UpdateOperationProviderAccountDto {
  @IsOptional()
  @IsString()
  providerCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  providerIdentifier?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  identifierType?: string;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @IsOptional()
  @IsObject()
  @Type(() => Object)
  metadata?: Record<string, unknown>;
}
