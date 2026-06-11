import { Injectable } from "@nestjs/common";
import {
  ExecutionEventLevel,
  ExecutionEventType,
  Prisma
} from "@prisma/client";
import {
  CONSULTATION_STATUSES,
  ConsultationRealtimeEvent,
  ExecutionEventTypeValue
} from "@fiscal/shared";
import { PrismaService } from "./prisma.service";
import { RealtimePublisherService } from "./realtime/realtime-publisher.service";

@Injectable()
export class ExecutionEventsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtimePublisher: RealtimePublisherService
  ) {}

  async create(input: {
    consultationId?: string;
    correlationId: string;
    tenantId?: string;
    workspaceId?: string;
    providerId?: string;
    type: ExecutionEventType;
    level: ExecutionEventLevel;
    message: string;
    metadata?: Record<string, unknown>;
  }) {
    const data: Prisma.ExecutionEventUncheckedCreateInput = {
      correlationId: input.correlationId,
      tenantId: input.tenantId,
      workspaceId: input.workspaceId,
      consultationId: input.consultationId,
      type: input.type,
      level: input.level,
      message: input.message,
      metadata: {
        providerId: input.providerId ?? null,
        event: input.type,
        ...(input.metadata ?? {})
      } as Prisma.InputJsonValue,
      service: process.env.SERVICE_NAME_WORKER ?? "fiscal-worker"
    };

    const createdEvent = await this.prisma.executionEvent.create({
      data
    });

    if (input.consultationId) {
      await this.realtimePublisher.publish({
        consultationId: input.consultationId,
        correlationId: input.correlationId,
        retryCount: Number(input.metadata?.retryCount ?? 0),
        status: this.resolveStatus(input.type, input.metadata),
        type: input.type,
        event: this.resolveRealtimeEvent(input.type),
        payload: {
          message: input.message,
          level: input.level,
          metadata: input.metadata ?? {}
        }
      });
    }

    return createdEvent;
  }

  private resolveRealtimeEvent(type: ExecutionEventTypeValue): ConsultationRealtimeEvent["event"] {
    if (type === "RETRY_SCHEDULED" || type === "RETRY_STARTED") {
      return "consultation.retrying";
    }

    if (type === "CONSULTATION_COMPLETED") {
      return "consultation.completed";
    }

    if (type === "CONSULTATION_TIMEOUT") {
      return "consultation.timeout";
    }

    if (type === "CONSULTATION_FAILED" || type === "DLQ_MOVED") {
      return "consultation.failed";
    }

    return "consultation.updated";
  }

  private resolveStatus(
    type: ExecutionEventTypeValue,
    metadata?: Record<string, unknown>
  ) {
    if (type === "CONSULTATION_COMPLETED") {
      return (metadata?.status as string | undefined) === CONSULTATION_STATUSES.PARTIAL_SUCCESS
        ? CONSULTATION_STATUSES.PARTIAL_SUCCESS
        : CONSULTATION_STATUSES.SUCCESS;
    }

    if (type === "CONSULTATION_TIMEOUT") {
      return CONSULTATION_STATUSES.TIMEOUT;
    }

    if (type === "CONSULTATION_FAILED" || type === "DLQ_MOVED") {
      return (metadata?.finalStatus as typeof CONSULTATION_STATUSES[keyof typeof CONSULTATION_STATUSES] | undefined)
        ?? CONSULTATION_STATUSES.FAILED;
    }

    if (type === "RETRY_SCHEDULED" || type === "RETRY_STARTED") {
      return CONSULTATION_STATUSES.RETRYING;
    }

    if (
      type === "MANUAL_CAPTCHA_REQUIRED" ||
      type === "MANUAL_CAPTCHA_WAIT_STARTED" ||
      type === "MANUAL_CAPTCHA_DETECTED"
    ) {
      return CONSULTATION_STATUSES.WAITING_FOR_MANUAL_CAPTCHA;
    }

    if (type === "MANUAL_CAPTCHA_COMPLETED") {
      return CONSULTATION_STATUSES.PROCESSING;
    }

    if (type === "PROCESSING_STARTED" || type === "PROVIDER_EXECUTION_STARTED" || type === "LOCK_ACQUIRED") {
      return CONSULTATION_STATUSES.PROCESSING;
    }

    return CONSULTATION_STATUSES.QUEUED;
  }
}
