import { IsBoolean, IsNotEmpty, IsOptional, IsString, MaxLength } from "class-validator";

export class ManualEmailDispatchConfirmationDto {
  @IsBoolean()
  inboxConfirmed!: boolean;

  @IsBoolean()
  attachmentInboxConfirmed!: boolean;

  @IsBoolean()
  pdfOpened!: boolean;

  @IsBoolean()
  pdfCorrect!: boolean;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  confirmedBy!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}
