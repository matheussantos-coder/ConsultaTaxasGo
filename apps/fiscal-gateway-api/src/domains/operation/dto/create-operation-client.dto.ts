import { Type } from "class-transformer";
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested
} from "class-validator";
import { CLIENT_CONTACT_ROLES, CLIENT_DOCUMENT_TYPES } from "@fiscal/shared";

export class OperationClientContactDto {
  @IsOptional()
  @IsString()
  @MaxLength(160)
  name?: string;

  @IsEmail()
  email!: string;

  @IsString()
  @IsIn(Object.values(CLIENT_CONTACT_ROLES))
  role!: keyof typeof CLIENT_CONTACT_ROLES;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsBoolean()
  receivesTaxEmails?: boolean;

  @IsOptional()
  @IsBoolean()
  isPrimary?: boolean;
}

export class OperationClientProviderAccountDto {
  @IsString()
  @IsNotEmpty()
  providerCode!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  providerIdentifier!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  identifierType!: string;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @IsOptional()
  @IsObject()
  @Type(() => Object)
  metadata?: Record<string, unknown>;
}

export class CreateOperationClientDto {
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

  @IsEmail()
  email!: string;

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

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => OperationClientContactDto)
  contacts!: OperationClientContactDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OperationClientProviderAccountDto)
  providerAccounts?: OperationClientProviderAccountDto[];
}
