import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException
} from "@nestjs/common";
import { ConsultationStatus, ExecutionEventLevel, ExecutionEventType, PayloadType, Prisma } from "@prisma/client";
import {
  CONSULTATION_STATUSES,
  EXECUTION_EVENT_TYPES,
  isConsultationActiveStatus,
  MAX_CONSULTATION_RETRIES
} from "@fiscal/shared";
import { PrismaService } from "../../modules/prisma/prisma.service";
import { QueueService } from "../../modules/queue/queue.service";
import { ExecutionEventsService } from "../../modules/observability/execution-events.service";
import { RawPayloadPersistenceService } from "../persistence/raw-payload-persistence.service";
import { CreateConsultationDto } from "../../domains/consultations/dto/create-consultation.dto";
import { ConsultationQueryService } from "./consultation-query.service";

@Injectable()
export class ConsultationExecutionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queueService: QueueService,
    private readonly executionEvents: ExecutionEventsService,
    private readonly rawPayloadPersistence: RawPayloadPersistenceService,
    private readonly consultationQueryService: ConsultationQueryService
  ) {}

  async create(
    dto: CreateConsultationDto,
    context: {
      correlationId: string;
      tenantId: string;
      workspaceId: string;
    }
  ) {
    const consultationMetadata = dto.metadata as Prisma.InputJsonValue | undefined;

    const workspace = await this.prisma.workspace.findFirst({
      where: {
        id: context.workspaceId,
        tenantId: context.tenantId,
        status: "ACTIVE"
      }
    });

    if (!workspace) {
      throw new UnprocessableEntityException("Workspace is not valid for tenant");
    }

    const provider = await this.prisma.provider.findFirst({
      where: {
        code: dto.providerCode,
        status: "ACTIVE"
      }
    });

    if (!provider) {
      throw new NotFoundException("Provider not found or inactive");
    }

    const duplicatedConsultation = await this.prisma.consultation.findFirst({
      where: {
        tenantId: context.tenantId,
        workspaceId: context.workspaceId,
        providerId: provider.id,
        municipalRegistration: dto.municipalRegistration,
        status: {
          in: Object.values(CONSULTATION_STATUSES).filter(isConsultationActiveStatus) as ConsultationStatus[]
        }
      }
    });

    if (duplicatedConsultation) {
      throw new ConflictException("An active consultation already exists for this registration and provider");
    }

    let consultation;

    try {
      consultation = await this.prisma.consultation.create({
        data: {
          tenantId: context.tenantId,
          workspaceId: context.workspaceId,
          providerId: provider.id,
          correlationId: context.correlationId,
          municipalRegistration: dto.municipalRegistration,
          status: ConsultationStatus.QUEUED,
          maxRetries: MAX_CONSULTATION_RETRIES,
          metadata: consultationMetadata
        },
        include: {
          provider: true,
          normalizedDebts: true,
          executionEvents: true
        }
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("An active consultation already exists for this registration and provider");
      }

      throw error;
    }

    await this.executionEvents.create({
      consultationId: consultation.id,
      correlationId: context.correlationId,
      tenantId: context.tenantId,
      workspaceId: context.workspaceId,
      providerId: provider.id,
      service: process.env.SERVICE_NAME_API ?? "fiscal-gateway-api",
      type: ExecutionEventType.CONSULTATION_CREATED,
      level: ExecutionEventLevel.INFO,
      message: "Consultation created",
      metadata: {
        providerCode: provider.code,
        municipalRegistration: dto.municipalRegistration
      }
    });

    const requestPayload = {
      consultationId: consultation.id,
      providerId: provider.id,
      providerCode: provider.code,
      tenantId: context.tenantId,
      workspaceId: context.workspaceId,
      municipalRegistration: dto.municipalRegistration,
      correlationId: context.correlationId,
      retryCount: 0,
      metadata: dto.metadata ?? null
    };

    await this.rawPayloadPersistence.persist({
      consultationId: consultation.id,
      tenantId: context.tenantId,
      providerId: provider.id,
      payloadType: PayloadType.REQUEST,
      payloadJson: requestPayload
    });

    await this.executionEvents.create({
      consultationId: consultation.id,
      correlationId: context.correlationId,
      tenantId: context.tenantId,
      workspaceId: context.workspaceId,
      providerId: provider.id,
      service: process.env.SERVICE_NAME_API ?? "fiscal-gateway-api",
      type: ExecutionEventType.PAYLOAD_PERSISTED,
      level: ExecutionEventLevel.INFO,
      message: "Request payload persisted",
      metadata: {
        payloadType: PayloadType.REQUEST
      }
    });

    let enqueuedJobId: string | null = null;

    try {
      const enqueuedJob = await this.queueService.enqueueConsultation({
        consultationId: consultation.id,
        tenantId: context.tenantId,
        workspaceId: context.workspaceId,
        providerId: provider.id,
        providerCode: provider.code,
        correlationId: context.correlationId,
        municipalRegistration: dto.municipalRegistration,
        attempt: 0
      });
      enqueuedJobId = enqueuedJob.id ?? null;
    } catch (error) {
      await this.prisma.consultation.update({
        where: { id: consultation.id },
        data: {
          status: ConsultationStatus.FAILED,
          failedAt: new Date(),
          errorMessage: error instanceof Error ? error.message : "Queue enqueue failed"
        }
      });

      await this.executionEvents.create({
        consultationId: consultation.id,
        correlationId: context.correlationId,
        tenantId: context.tenantId,
        workspaceId: context.workspaceId,
        providerId: provider.id,
        service: process.env.SERVICE_NAME_API ?? "fiscal-gateway-api",
        type: ExecutionEventType.CONSULTATION_FAILED,
        level: ExecutionEventLevel.ERROR,
        message: "Consultation enqueue failed",
        metadata: {
          reason: error instanceof Error ? error.message : "Queue enqueue failed"
        }
      });

      throw error;
    }

    await this.executionEvents.create({
      consultationId: consultation.id,
      correlationId: context.correlationId,
      tenantId: context.tenantId,
      workspaceId: context.workspaceId,
      providerId: provider.id,
      service: process.env.SERVICE_NAME_API ?? "fiscal-gateway-api",
      type: ExecutionEventType.JOB_ENQUEUED,
      level: ExecutionEventLevel.INFO,
      message: "Consultation job enqueued",
      metadata: {
        providerCode: provider.code,
        jobId: enqueuedJobId
      }
    });

    return this.consultationQueryService.getById(
      consultation.id,
      context.tenantId,
      context.workspaceId
    );
  }
}
