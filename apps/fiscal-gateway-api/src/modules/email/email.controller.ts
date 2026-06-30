import { Body, Controller, Get, Param, Post, Query, Req, Res, StreamableFile, UseGuards } from "@nestjs/common";
import { randomUUID } from "crypto";
import { Response } from "express";
import { CORRELATION_ID_HEADER, USER_ROLES } from "@fiscal/shared";
import { CreateEmailDispatchDryRunDto } from "../../domains/email/dto/create-email-dispatch-dry-run.dto";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { Roles } from "../auth/roles.decorator";
import { RolesGuard } from "../auth/roles.guard";
import { TenantGuard } from "../auth/tenant.guard";
import { EmailDispatchService } from "./email-dispatch.service";
import { EmailDispatchSenderService } from "./email-dispatch-sender.service";
import { SendEmailDispatchDto } from "../../domains/email/dto/send-email-dispatch.dto";
import { PollEmailDispatchStatusDto } from "../../domains/email/dto/poll-email-dispatch-status.dto";
import { ManualEmailDispatchConfirmationDto } from "../../domains/email/dto/manual-email-dispatch-confirmation.dto";
import { EmailDispatchStatusService } from "./email-dispatch-status.service";
import { EmailAutoDispatchService } from "./email-auto-dispatch.service";
import { EmailAttachmentDeliveryService } from "./email-attachment-delivery.service";

@Controller("email-dispatches")
export class EmailController {
  constructor(
    private readonly emailDispatchService: EmailDispatchService,
    private readonly emailDispatchSenderService: EmailDispatchSenderService,
    private readonly emailDispatchStatusService: EmailDispatchStatusService,
    private readonly emailAutoDispatchService: EmailAutoDispatchService,
    private readonly emailAttachmentDeliveryService: EmailAttachmentDeliveryService
  ) {}

  @Get("download/:token")
  async downloadAttachment(@Param("token") token: string, @Res({ passthrough: true }) response: Response) {
    const result = await this.emailAttachmentDeliveryService.readAttachmentFromToken(token);
    response.setHeader("Content-Type", result.attachment.mimeType);
    response.setHeader("Content-Disposition", `attachment; filename="${result.attachment.fileName}"`);
    return new StreamableFile(result.content);
  }

  @Post("dry-run")
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.ANALYST, USER_ROLES.SYSTEM)
  createDryRun(@Body() body: CreateEmailDispatchDryRunDto, @Req() request: any) {
    return this.emailDispatchService.createDryRun(body, {
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId,
      correlationId: request.headers[CORRELATION_ID_HEADER] ?? randomUUID()
    });
  }

  @Get()
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.ANALYST, USER_ROLES.SUPPORT, USER_ROLES.SYSTEM)
  list(
    @Query("clientId") clientId: string | undefined,
    @Query("consultationId") consultationId: string | undefined,
    @Query("status") status: string | undefined,
    @Query("providerMessageId") providerMessageId: string | undefined,
    @Req() request: any
  ) {
    return this.emailDispatchService.listHistory(
      {
        clientId,
        consultationId,
        status,
        providerMessageId
      },
      {
        tenantId: request.user.tenantId,
        workspaceId: request.user.workspaceId
      }
    );
  }

  @Get(":id")
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.ANALYST, USER_ROLES.SUPPORT, USER_ROLES.SYSTEM)
  getById(@Param("id") id: string, @Req() request: any) {
    return this.emailDispatchService.getHistoryById(id, {
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId
    });
  }

  @Post("auto/from-consultation/:consultationId")
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.ANALYST, USER_ROLES.SYSTEM)
  autoFromConsultation(@Param("consultationId") consultationId: string, @Req() request: any) {
    return this.emailAutoDispatchService.handleConsultationCompleted({
      consultationId,
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId,
      correlationId: request.headers[CORRELATION_ID_HEADER] ?? randomUUID()
    });
  }

  @Post(":id/send")
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.ANALYST, USER_ROLES.SYSTEM)
  send(@Param("id") id: string, @Body() _body: SendEmailDispatchDto, @Req() request: any) {
    return this.emailDispatchSenderService.send({
      dispatchId: id,
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId
    });
  }

  @Post(":id/poll-status")
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.ANALYST, USER_ROLES.SYSTEM)
  pollStatus(@Param("id") id: string, @Body() _body: PollEmailDispatchStatusDto, @Req() request: any) {
    return this.emailDispatchStatusService.pollStatus({
      dispatchId: id,
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId
    });
  }

  @Post(":id/manual-confirmation")
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.SYSTEM)
  manualConfirmation(@Param("id") id: string, @Body() body: ManualEmailDispatchConfirmationDto, @Req() request: any) {
    return this.emailDispatchService.manualConfirmation(id, body, {
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId
    });
  }
}
