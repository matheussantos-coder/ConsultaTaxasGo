import { ArrayMinSize, IsArray, IsBoolean, IsOptional, IsString, MaxLength } from "class-validator";

export class BlockDuplicateTestClientsDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  clientIds!: string[];

  @IsOptional()
  @IsBoolean()
  markAsTest?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  reason?: string;
}

export class UpdateOperationEmailTemplateDto {
  @IsString()
  @MaxLength(120)
  name!: string;

  @IsString()
  @MaxLength(255)
  subject!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  greeting?: string;

  @IsString()
  body!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  signature?: string;
}

export class PreviewOperationEmailTemplateDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  subject?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  greeting?: string;

  @IsOptional()
  @IsString()
  body?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  signature?: string;

  @IsOptional()
  variables?: Record<string, string | number | null>;
}
