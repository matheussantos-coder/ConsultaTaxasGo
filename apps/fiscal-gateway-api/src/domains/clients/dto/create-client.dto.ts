import { Type } from "class-transformer";
import { IsIn, IsNotEmpty, IsObject, IsOptional, IsString, MaxLength } from "class-validator";
import { CLIENT_DOCUMENT_TYPES } from "@fiscal/shared";

export class CreateClientDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  document!: string;

  @IsString()
  @IsIn(Object.values(CLIENT_DOCUMENT_TYPES))
  documentType!: keyof typeof CLIENT_DOCUMENT_TYPES;

  @IsOptional()
  @IsString()
  taxpayerId?: string;

  @IsOptional()
  @IsObject()
  @Type(() => Object)
  metadata?: Record<string, unknown>;
}
