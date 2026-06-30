import { Type } from "class-transformer";
import { IsArray, IsBoolean, IsEmail, IsIn, IsOptional, IsString, MaxLength, ValidateNested } from "class-validator";
import { CLIENT_DOCUMENT_TYPES } from "@fiscal/shared";
import { OperationClientContactDto, OperationClientProviderAccountDto } from "./create-operation-client.dto";

export class UpdateOperationClientDto {
  @IsOptional()
  @IsString()
  @MaxLength(160)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  document?: string;

  @IsOptional()
  @IsString()
  @IsIn(Object.values(CLIENT_DOCUMENT_TYPES))
  documentType?: keyof typeof CLIENT_DOCUMENT_TYPES;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  phone?: string;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @IsOptional()
  @IsBoolean()
  receivesTaxEmails?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  source?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  importSource?: string;

  @IsOptional()
  @IsBoolean()
  isTest?: boolean;

  @IsOptional()
  @IsBoolean()
  processingBlocked?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  processingBlockedReason?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OperationClientContactDto)
  contacts?: OperationClientContactDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OperationClientProviderAccountDto)
  providerAccounts?: OperationClientProviderAccountDto[];
}
