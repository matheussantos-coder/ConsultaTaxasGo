import { IsBoolean, IsEmail, IsIn, IsOptional, IsString, MaxLength } from "class-validator";
import { CLIENT_CONTACT_ROLES } from "@fiscal/shared";

export class UpdateOperationContactDto {
  @IsOptional()
  @IsString()
  @MaxLength(160)
  name?: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @IsString()
  @IsIn(Object.values(CLIENT_CONTACT_ROLES))
  role?: keyof typeof CLIENT_CONTACT_ROLES;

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
