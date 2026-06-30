import { Body, Controller, Headers, Post, UnauthorizedException } from "@nestjs/common";
import { Type } from "class-transformer";
import { IsArray, IsBoolean, IsIn, IsObject, IsOptional, IsString, ValidateNested } from "class-validator";
import { ContactImportInternalService } from "./contact-import-internal.service";

class InternalImportProviderAccountDto {
  @IsString()
  @IsIn(["goiania", "aparecida"])
  providerCode!: "goiania" | "aparecida";

  @IsString()
  providerIdentifier!: string;

  @IsString()
  @IsIn(["inscricao_municipal", "cpf_cnpj"])
  identifierType!: "inscricao_municipal" | "cpf_cnpj";

  @IsObject()
  @Type(() => Object)
  metadata!: Record<string, unknown>;
}

class InternalImportClientDto {
  @IsOptional()
  @IsString()
  existingClientId?: string | null;

  @IsString()
  name!: string;

  @IsOptional()
  @IsString()
  legalName?: string | null;

  @IsOptional()
  @IsString()
  email?: string | null;

  @IsOptional()
  @IsString()
  phone?: string | null;

  @IsOptional()
  @IsString()
  cpf?: string | null;

  @IsOptional()
  @IsString()
  cnpj?: string | null;

  @IsString()
  primaryDocument!: string;

  @IsString()
  @IsIn(["CPF", "CNPJ"])
  primaryDocumentType!: "CPF" | "CNPJ";

  @IsOptional()
  @IsString()
  state?: string | null;

  @IsObject()
  @Type(() => Object)
  metadata!: Record<string, unknown>;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => InternalImportProviderAccountDto)
  providerAccounts!: InternalImportProviderAccountDto[];
}

class InternalImportContextDto {
  @IsString()
  tenantId!: string;

  @IsString()
  workspaceId!: string;
}

class InternalImportApplyDto extends InternalImportContextDto {
  @IsOptional()
  @IsBoolean()
  metadataOnly?: boolean;

  @ValidateNested()
  @Type(() => InternalImportClientDto)
  candidate!: InternalImportClientDto;
}

@Controller("internal/contact-import")
export class ContactImportInternalController {
  constructor(private readonly contactImportInternalService: ContactImportInternalService) {}

  @Post("clients")
  async listClients(
    @Headers("x-internal-api-token") token: string | undefined,
    @Body() body: InternalImportContextDto
  ) {
    this.ensureInternalToken(token);
    return this.contactImportInternalService.listClients({
      tenantId: body.tenantId,
      workspaceId: body.workspaceId
    });
  }

  @Post("apply")
  async applyCandidate(
    @Headers("x-internal-api-token") token: string | undefined,
    @Body() body: InternalImportApplyDto
  ) {
    this.ensureInternalToken(token);
    return this.contactImportInternalService.applyCandidate(
      {
        tenantId: body.tenantId,
        workspaceId: body.workspaceId
      },
      body.candidate,
      { metadataOnly: body.metadataOnly === true }
    );
  }

  private ensureInternalToken(token: string | undefined) {
    if (!token || token !== process.env.INTERNAL_API_TOKEN) {
      throw new UnauthorizedException("INVALID_INTERNAL_API_TOKEN");
    }
  }
}
