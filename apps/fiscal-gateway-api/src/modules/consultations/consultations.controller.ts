import { randomUUID } from "crypto";
import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Req,
  StreamableFile,
  Res,
  UseGuards
} from "@nestjs/common";
import { Response } from "express";
import { CORRELATION_ID_HEADER, USER_ROLES } from "@fiscal/shared";
import { CreateConsultationDto } from "../../domains/consultations/dto/create-consultation.dto";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { Roles } from "../auth/roles.decorator";
import { RolesGuard } from "../auth/roles.guard";
import { TenantGuard } from "../auth/tenant.guard";
import { ConsultationsService } from "./consultations.service";
import { ConsultationRealtimeService } from "../../services/realtime/consultation-realtime.service";
import { ExecutionEventsService } from "../observability/execution-events.service";
import { ExecutionEventLevel, ExecutionEventType } from "@prisma/client";

@Controller("consultations")
export class ConsultationsController {
  constructor(
    private readonly consultationsService: ConsultationsService,
    private readonly consultationRealtimeService: ConsultationRealtimeService,
    private readonly executionEventsService: ExecutionEventsService
  ) {}

  @Post()
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.ANALYST, USER_ROLES.SYSTEM)
  create(@Body() body: CreateConsultationDto, @Req() request: any) {
    return this.consultationsService.create({
      dto: body,
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId,
      correlationId:
        request.headers[CORRELATION_ID_HEADER] ?? randomUUID()
    });
  }

  @Get(":id")
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.ANALYST, USER_ROLES.SUPPORT, USER_ROLES.SYSTEM)
  getById(@Param("id") id: string, @Req() request: any) {
    return this.consultationsService.getById(id, {
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId
    });
  }

  @Get(":id/payloads")
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN, USER_ROLES.SUPPORT, USER_ROLES.SYSTEM)
  getPayloads(@Param("id") id: string, @Req() request: any) {
    return this.consultationsService.getPayloads(id, {
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId
    });
  }

  @Get(":id/evidences")
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.ANALYST, USER_ROLES.SUPPORT, USER_ROLES.SYSTEM)
  getEvidences(@Param("id") id: string, @Req() request: any) {
    return this.consultationsService.getEvidences(id, {
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId
    });
  }

  @Get(":id/protocol")
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.ANALYST, USER_ROLES.SUPPORT, USER_ROLES.SYSTEM)
  getProtocol(@Param("id") id: string, @Req() request: any) {
    return this.consultationsService.getProtocol(id, {
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId
    });
  }

  @Get(":id/captcha")
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.ANALYST, USER_ROLES.SUPPORT, USER_ROLES.SYSTEM)
  getCaptcha(@Param("id") id: string, @Req() request: any) {
    return this.consultationsService.getCaptcha(id, {
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId
    });
  }

  @Get(":id/pdf")
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.ANALYST, USER_ROLES.SUPPORT, USER_ROLES.SYSTEM)
  getPdf(@Param("id") id: string, @Req() request: any) {
    return this.consultationsService.getPdf(id, {
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId
    });
  }

  @Get(":id/evidences/:evidenceId/content")
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.ANALYST, USER_ROLES.SUPPORT, USER_ROLES.SYSTEM)
  async getEvidenceContent(
    @Param("id") id: string,
    @Param("evidenceId") evidenceId: string,
    @Req() request: any,
    @Res({ passthrough: true }) response: Response
  ) {
    const evidence = await this.consultationsService.getEvidenceContent(id, evidenceId, {
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId
    });

    response.setHeader("Content-Type", evidence.mimeType);
    return new StreamableFile(evidence.content);
  }

  @Get(":id/stream")
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.ANALYST, USER_ROLES.SUPPORT, USER_ROLES.SYSTEM)
  async streamConsultation(
    @Param("id") id: string,
    @Req() request: any,
    @Res() response: Response
  ) {
    const consultation = await this.consultationsService.getRecordById(id, {
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId
    });
    const snapshot = await this.consultationsService.getById(id, {
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId
    });

    this.consultationRealtimeService.register(consultation.id, response);
    this.consultationRealtimeService.emitSnapshot(response, snapshot);

    await this.executionEventsService.create({
      consultationId: consultation.id,
      correlationId: consultation.correlationId,
      tenantId: consultation.tenantId,
      workspaceId: consultation.workspaceId,
      providerId: consultation.providerId,
      service: process.env.SERVICE_NAME_API ?? "fiscal-gateway-api",
      type: ExecutionEventType.REALTIME_CONNECTED,
      level: ExecutionEventLevel.INFO,
      message: "Realtime stream connected",
      metadata: {
        executionStage: "realtime_connected"
      }
    });

    request.on("close", async () => {
      await this.executionEventsService.create({
        consultationId: consultation.id,
        correlationId: consultation.correlationId,
        tenantId: consultation.tenantId,
        workspaceId: consultation.workspaceId,
        providerId: consultation.providerId,
        service: process.env.SERVICE_NAME_API ?? "fiscal-gateway-api",
        type: ExecutionEventType.REALTIME_DISCONNECTED,
        level: ExecutionEventLevel.INFO,
        message: "Realtime stream disconnected",
        metadata: {
          executionStage: "realtime_disconnected"
        }
      });
    });
  }
}
