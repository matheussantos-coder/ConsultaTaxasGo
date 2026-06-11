import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { Response } from "express";
import IORedis from "ioredis";
import {
  CONSULTATION_REALTIME_CHANNEL,
  CONSULTATION_REALTIME_HEARTBEAT_MS,
  CONSULTATION_STATUSES,
  ConsultationRealtimeEvent
} from "@fiscal/shared";
import { ConsultationStatusValue, ExecutionEventTypeValue } from "@fiscal/shared";

interface ConsultationSnapshot {
  id: string;
  correlationId: string;
  status: ConsultationStatusValue;
  retryCount: number;
  events: Array<{
    type: ExecutionEventTypeValue;
    level: string;
    message: string;
    metadata: Record<string, unknown> | null;
  }>;
}

interface StreamSubscriber {
  id: string;
  consultationId: string;
  response: Response;
  heartbeat: NodeJS.Timeout;
}

@Injectable()
export class ConsultationRealtimeService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ConsultationRealtimeService.name);
  private readonly subscriber = new IORedis(process.env.REDIS_URL ?? "redis://localhost:6379", {
    maxRetriesPerRequest: null
  });
  private readonly subscribers = new Map<string, Map<string, StreamSubscriber>>();

  async onModuleInit() {
    await this.subscriber.subscribe(CONSULTATION_REALTIME_CHANNEL);

    this.subscriber.on("message", (_channel, payload) => {
      const event = JSON.parse(payload) as ConsultationRealtimeEvent;
      this.emit(event.consultationId, event);
    });
  }

  register(consultationId: string, response: Response) {
    const subscriberId = `${consultationId}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    response.setHeader("Content-Type", "text/event-stream");
    response.setHeader("Cache-Control", "no-cache, no-transform");
    response.setHeader("Connection", "keep-alive");
    response.setHeader("X-Accel-Buffering", "no");
    response.flushHeaders?.();
    response.write("retry: 5000\n\n");

    const heartbeat = setInterval(() => {
      response.write(`event: heartbeat\ndata: ${JSON.stringify({ consultationId, ts: new Date().toISOString() })}\n\n`);
    }, CONSULTATION_REALTIME_HEARTBEAT_MS);

    const record: StreamSubscriber = {
      id: subscriberId,
      consultationId,
      response,
      heartbeat
    };

    if (!this.subscribers.has(consultationId)) {
      this.subscribers.set(consultationId, new Map());
    }

    this.subscribers.get(consultationId)?.set(subscriberId, record);

    response.on("close", () => {
      this.unregister(consultationId, subscriberId);
    });

    return subscriberId;
  }

  emitSnapshot(response: Response, snapshot: ConsultationSnapshot) {
    for (const event of snapshot.events) {
      const realtimeEvent: ConsultationRealtimeEvent = {
        consultationId: snapshot.id,
        correlationId: snapshot.correlationId,
        retryCount: snapshot.retryCount,
        status: this.resolveStatus(event.type, snapshot.status, event.metadata ?? undefined),
        type: event.type,
        event: this.resolveRealtimeEvent(event.type),
        payload: {
          message: event.message,
          level: event.level,
          metadata: event.metadata ?? {}
        }
      };

      response.write(`event: ${realtimeEvent.event}\ndata: ${JSON.stringify(realtimeEvent)}\n\n`);
    }
  }

  emit(consultationId: string, event: ConsultationRealtimeEvent) {
    const listeners = this.subscribers.get(consultationId);
    if (!listeners?.size) {
      return;
    }

    const serialized = `event: ${event.event}\ndata: ${JSON.stringify(event)}\n\n`;

    for (const subscriber of listeners.values()) {
      subscriber.response.write(serialized);
    }
  }

  unregister(consultationId: string, subscriberId: string) {
    const listeners = this.subscribers.get(consultationId);
    const subscriber = listeners?.get(subscriberId);

    if (!subscriber) {
      return;
    }

    clearInterval(subscriber.heartbeat);
    listeners?.delete(subscriberId);

    if (!listeners?.size) {
      this.subscribers.delete(consultationId);
    }

    this.logger.debug(`Realtime subscriber removed for consultation ${consultationId}`);
  }

  async onModuleDestroy() {
    for (const listeners of this.subscribers.values()) {
      for (const subscriber of listeners.values()) {
        clearInterval(subscriber.heartbeat);
        subscriber.response.end();
      }
    }

    this.subscribers.clear();
    await this.subscriber.unsubscribe(CONSULTATION_REALTIME_CHANNEL);
    await this.subscriber.quit();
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
    currentStatus: ConsultationStatusValue,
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
      return (
        (metadata?.finalStatus as ConsultationStatusValue | undefined) ??
        currentStatus ??
        CONSULTATION_STATUSES.FAILED
      );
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
