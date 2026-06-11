import { Injectable } from "@nestjs/common";
import { CreateConsultationDto } from "../../domains/consultations/dto/create-consultation.dto";
import { ConsultationExecutionService } from "../../services/execution/consultation-execution.service";
import { ConsultationQueryService } from "../../services/execution/consultation-query.service";

@Injectable()
export class ConsultationsService {
  constructor(
    private readonly consultationExecutionService: ConsultationExecutionService,
    private readonly consultationQueryService: ConsultationQueryService
  ) {}

  async create(input: {
    dto: CreateConsultationDto;
    tenantId: string;
    workspaceId: string;
    correlationId: string;
  }) {
    return this.consultationExecutionService.create(input.dto, {
      tenantId: input.tenantId,
      workspaceId: input.workspaceId,
      correlationId: input.correlationId
    });
  }

  async getById(id: string, context: { tenantId: string; workspaceId: string }) {
    return this.consultationQueryService.getById(id, context.tenantId, context.workspaceId);
  }

  async getPayloads(id: string, context: { tenantId: string; workspaceId: string }) {
    return this.consultationQueryService.getPayloads(id, context.tenantId, context.workspaceId);
  }

  async getEvidences(id: string, context: { tenantId: string; workspaceId: string }) {
    return this.consultationQueryService.getEvidences(id, context.tenantId, context.workspaceId);
  }

  async getProtocol(id: string, context: { tenantId: string; workspaceId: string }) {
    return this.consultationQueryService.getProtocol(id, context.tenantId, context.workspaceId);
  }

  async getCaptcha(id: string, context: { tenantId: string; workspaceId: string }) {
    return this.consultationQueryService.getCaptcha(id, context.tenantId, context.workspaceId);
  }

  async getPdf(id: string, context: { tenantId: string; workspaceId: string }) {
    return this.consultationQueryService.getPdf(id, context.tenantId, context.workspaceId);
  }

  async getEvidenceContent(
    id: string,
    evidenceId: string,
    context: { tenantId: string; workspaceId: string }
  ) {
    return this.consultationQueryService.getEvidenceContent(
      id,
      evidenceId,
      context.tenantId,
      context.workspaceId
    );
  }

  async getRecordById(id: string, context: { tenantId: string; workspaceId: string }) {
    return this.consultationQueryService.getRecordById(id, context.tenantId, context.workspaceId);
  }
}
