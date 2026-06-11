import { IsBoolean, IsNotEmpty, IsString, MaxLength } from "class-validator";

export class CreateEmailDispatchDryRunDto {
  @IsString()
  @IsNotEmpty()
  clientId!: string;

  @IsString()
  @IsNotEmpty()
  consultationId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  templateKey!: string;

  @IsBoolean()
  includeAttachments!: boolean;
}
