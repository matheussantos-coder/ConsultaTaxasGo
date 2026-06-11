import { Injectable } from "@nestjs/common";
import { ExecutionEventLevel, ExecutionEventType, Prisma } from "@prisma/client";
import {
  CONSULTATION_STATUSES,
  ConsultationRealtimeEvent,
  ExecutionEventTypeValue
} from "@fiscal/shared";
import { PrismaService } from "../prisma/prisma.service";
import { RealtimePublisherService } from "../../services/realtime/realtime-publisher.service";

interface EventInput {
  consultationId?: string;
  correlationId: string;
  tenantId?: string;
  workspaceId?: string;
  providerId?: string;
  service: string;
  type: ExecutionEventType;
  level: ExecutionEventLevel;
  message: string;
  metadata?: Record<string, unknown>;
}

@Injectable()
export class ExecutionEventsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtimePublisher: RealtimePublisherService
  ) {}

  async create(event: EventInput) {
    const data: Prisma.ExecutionEventUncheckedCreateInput = {
      consultationId: event.consultationId,
      correlationId: event.correlationId,
      tenantId: event.tenantId,
      workspaceId: event.workspaceId,
      service: event.service,
      type: event.type,
      level: event.level,
      message: event.message,
      metadata: {
        providerId: event.providerId ?? null,
        event: event.type,
        ...(event.metadata ?? {})
      } as Prisma.InputJsonValue
    };

    const createdEvent = await this.prisma.executionEvent.create({
      data
    });

    if (event.consultationId) {
      await this.realtimePublisher.publish({
        consultationId: event.consultationId,
        correlationId: event.correlationId,
        retryCount: Number(event.metadata?.retryCount ?? 0),
        status: this.resolveStatus(event.type, event.metadata),
        type: event.type,
        event: this.resolveRealtimeEvent(event.type),
        payload: {
          message: event.message,
          level: event.level,
          metadata: event.metadata ?? {}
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
