import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards
} from "@nestjs/common";
import type { Response } from "express";
import { USER_ROLES } from "@fiscal/shared";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { Roles } from "../auth/roles.decorator";
import { RolesGuard } from "../auth/roles.guard";
import { TenantGuard } from "../auth/tenant.guard";
import { CreateOperationClientDto, OperationClientContactDto, OperationClientProviderAccountDto } from "../../domains/operation/dto/create-operation-client.dto";
import { UpdateOperationClientDto } from "../../domains/operation/dto/update-operation-client.dto";
import { UpdateOperationContactDto } from "../../domains/operation/dto/update-operation-contact.dto";
import { UpdateOperationProviderAccountDto } from "../../domains/operation/dto/update-operation-provider-account.dto";
import { RunOperationConsultationDto } from "../../domains/operation/dto/run-consultation.dto";
import {
  BlockDuplicateTestClientsDto,
  PreviewOperationEmailTemplateDto,
  UpdateOperationEmailTemplateDto
} from "../../domains/operation/dto/block-duplicate-test-clients.dto";
import { OperationService } from "./operation.service";
import { EmailTemplateService } from "../email/email-template.service";

@Controller("operation")
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.ANALYST, USER_ROLES.SUPPORT, USER_ROLES.SYSTEM)
export class OperationController {
  constructor(
    private readonly operationService: OperationService,
    private readonly emailTemplateService: EmailTemplateService
  ) {}

  @Get("dashboard")
  dashboard(@Req() request: any) {
    return this.operationService.getDashboard(this.context(request));
  }

  @Get("providers")
  providers() {
    return this.operationService.getProviders();
  }

  @Get("clients")
  clients(@Req() request: any) {
    return this.operationService.listClients(this.context(request));
  }

  @Get("clients/summary")
  clientsSummary(@Req() request: any) {
    return this.operationService.getClientSummary(this.context(request));
  }

  @Get("clients/duplicates")
  clientDuplicates(@Req() request: any) {
    return this.operationService.listDuplicateClients(this.context(request));
  }

  @Post("clients/duplicates/block-test-records")
  blockDuplicateTestRecords(@Body() body: BlockDuplicateTestClientsDto, @Req() request: any) {
    return this.operationService.blockDuplicateTestClients(body.clientIds, this.context(request), {
      reason: body.reason,
      markAsTest: body.markAsTest
    });
  }

  @Post("clients")
  createClient(@Body() body: CreateOperationClientDto, @Req() request: any) {
    return this.operationService.createClient(body, this.context(request));
  }

  @Get("clients/:id")
  getClient(@Param("id") id: string, @Req() request: any) {
    return this.operationService.getClient(id, this.context(request));
  }

  @Patch("clients/:id")
  updateClient(@Param("id") id: string, @Body() body: UpdateOperationClientDto, @Req() request: any) {
    return this.operationService.updateClient(id, body, this.context(request));
  }

  @Delete("clients/:id")
  deleteClient(@Param("id") id: string, @Req() request: any) {
    return this.operationService.deactivateClient(id, this.context(request));
  }

  @Post("clients/:id/contacts")
  addContact(@Param("id") id: string, @Body() body: OperationClientContactDto, @Req() request: any) {
    return this.operationService.addContact(id, body, this.context(request));
  }

  @Patch("clients/:id/contacts/:contactId")
  updateContact(
    @Param("id") id: string,
    @Param("contactId") contactId: string,
    @Body() body: UpdateOperationContactDto,
    @Req() request: any
  ) {
    return this.operationService.updateContact(id, contactId, body, this.context(request));
  }

  @Post("clients/:id/provider-accounts")
  addProviderAccount(
    @Param("id") id: string,
    @Body() body: OperationClientProviderAccountDto,
    @Req() request: any
  ) {
    return this.operationService.addProviderAccount(id, body, this.context(request));
  }

  @Patch("clients/:id/provider-accounts/:accountId")
  updateProviderAccount(
    @Param("id") id: string,
    @Param("accountId") accountId: string,
    @Body() body: UpdateOperationProviderAccountDto,
    @Req() request: any
  ) {
    return this.operationService.updateProviderAccount(id, accountId, body, this.context(request));
  }

  @Delete("clients/:id/provider-accounts/:accountId")
  deleteProviderAccount(@Param("id") id: string, @Param("accountId") accountId: string, @Req() request: any) {
    return this.operationService.deleteProviderAccount(id, accountId, this.context(request));
  }

  @Post("clients/:id/run-consultation")
  runConsultation(@Param("id") id: string, @Body() body: RunOperationConsultationDto, @Req() request: any) {
    return this.operationService.runManualConsultation(id, body, this.context(request));
  }

  @Get("executions")
  executions(
    @Query("date") date: string | undefined,
    @Query("startDate") startDate: string | undefined,
    @Query("endDate") endDate: string | undefined,
    @Query("provider") provider: string | undefined,
    @Query("providerCode") providerCode: string | undefined,
    @Query("status") status: string | undefined,
    @Query("client") client: string | undefined,
    @Query("clientName") clientName: string | undefined,
    @Query("withDebts") withDebts: string | undefined,
    @Query("emailSent") emailSent: string | undefined,
    @Query("hasError") hasError: string | undefined,
    @Req() request: any
  ) {
    return this.operationService.listExecutions(
      {
        date,
        startDate,
        endDate,
        provider,
        providerCode,
        status,
        client,
        clientName,
        withDebts,
        emailSent,
        hasError
      },
      this.context(request)
    );
  }

  @Get("executions/:id")
  execution(@Param("id") id: string, @Req() request: any) {
    return this.operationService.getExecution(id, this.context(request));
  }

  @Get("daily-results")
  dailyResults(@Req() request: any) {
    return this.operationService.listDailyResults(this.context(request));
  }

  @Get("daily-results/:date")
  dailyResult(@Param("date") date: string) {
    return this.operationService.getDailyResult(date);
  }

  @Get("batches/:batchId/clients")
  batchClients(
    @Param("batchId") batchId: string,
    @Query("outcome") outcome: string | undefined,
    @Query("provider") provider: string | undefined,
    @Query("status") status: string | undefined,
    @Query("search") search: string | undefined,
    @Query("page") page: string | undefined,
    @Query("pageSize") pageSize: string | undefined,
    @Req() request: any
  ) {
    return this.operationService.listBatchClients(
      batchId,
      {
        outcome,
        provider,
        status,
        search,
        page,
        pageSize
      },
      this.context(request)
    );
  }

  @Get("batches/:batchId/clients/export.csv")
  async exportBatchClientsCsv(
    @Param("batchId") batchId: string,
    @Query("outcome") outcome: string | undefined,
    @Query("provider") provider: string | undefined,
    @Query("status") status: string | undefined,
    @Query("search") search: string | undefined,
    @Req() request: any,
    @Res() response: Response
  ) {
    const csv = await this.operationService.exportBatchClientsCsv(
      batchId,
      {
        outcome,
        provider,
        status,
        search
      },
      this.context(request)
    );

    response.setHeader("Content-Type", "text/csv; charset=utf-8");
    response.setHeader("Content-Disposition", `attachment; filename="batch-${batchId}-clients.csv"`);
    response.send(csv);
  }

  @Get("alerts")
  alerts(@Req() request: any) {
    return this.operationService.listAlerts(this.context(request));
  }

  @Get("email/template")
  getOperationEmailTemplate(@Req() request: any) {
    return this.emailTemplateService.getOperationTemplate(this.context(request));
  }

  @Put("email/template")
  updateOperationEmailTemplate(@Body() body: UpdateOperationEmailTemplateDto, @Req() request: any) {
    return this.emailTemplateService.saveOperationTemplate(body, this.context(request));
  }

  @Post("email/template/preview")
  previewOperationEmailTemplate(@Body() body: PreviewOperationEmailTemplateDto, @Req() request: any) {
    return this.emailTemplateService.previewOperationTemplate({
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId,
      subject: body.subject,
      greeting: body.greeting,
      body: body.body,
      signature: body.signature,
      variables: body.variables
    });
  }

  private context(request: any) {
    return {
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId
    };
  }
}
