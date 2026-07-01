import { randomUUID } from "node:crypto";
import { Injectable, OnModuleDestroy } from "@nestjs/common";
import { Queue } from "bullmq";
import IORedis from "ioredis";
import {
  CONSULTATION_DLQ_QUEUE,
  CONSULTATION_QUEUE,
  DAILY_BATCH_QUEUE,
  DailyBatchJobPayload,
  ConsultationJobPayload
} from "@fiscal/shared";

interface DeadLetterPayload {
  consultationId: string;
  correlationId: string;
  providerCode: string;
  municipalRegistration: string;
  reason: string;
  retryCount: number;
  metadata?: Record<string, unknown>;
}

@Injectable()
export class ConsultationQueueService implements OnModuleDestroy {
  private readonly connection = new IORedis(process.env.REDIS_URL ?? "redis://localhost:6379", {
    maxRetriesPerRequest: null
  });

  private readonly queue = new Queue(CONSULTATION_QUEUE, {
    connection: this.connection,
    defaultJobOptions: {
      attempts: 1,
      removeOnComplete: 100,
      removeOnFail: 1000
    }
  });

  private readonly dlq = new Queue(CONSULTATION_DLQ_QUEUE, {
    connection: this.connection,
    defaultJobOptions: {
      attempts: 1,
      removeOnComplete: 100,
      removeOnFail: 1000
    }
  });
  private readonly dailyBatchQueue = new Queue(DAILY_BATCH_QUEUE, {
    connection: this.connection,
    defaultJobOptions: {
      attempts: 1,
      removeOnComplete: 100,
      removeOnFail: 1000
    }
  });

  async enqueueConsultation(payload: ConsultationJobPayload, delayMs = 0) {
    const dedupeKey = [
      payload.tenantId,
      payload.workspaceId,
      payload.providerId,
      payload.municipalRegistration
    ].join("__");
    const dedupeId = payload.attempt > 0 ? `${dedupeKey}__attempt_${payload.attempt}` : dedupeKey;

    return this.queue.add("consultation.execute", {
      ...payload,
      enqueuedAt: new Date().toISOString()
    }, {
      delay: delayMs,
      jobId: `${dedupeKey}__${payload.attempt}__${Date.now()}__${randomUUID().slice(0, 6)}`,
      deduplication: {
        id: dedupeId
      }
    });
  }

  async moveToDlq(payload: DeadLetterPayload) {
    return this.dlq.add("consultation.dlq", payload, {
      jobId: `dlq__${payload.consultationId}__${Date.now()}`
    });
  }

  async enqueueDailyBatch(payload: DailyBatchJobPayload) {
    const jobId = [
      "daily-batch",
      payload.trigger,
      payload.tenantId,
      payload.workspaceId,
      payload.batchId ?? "new",
      payload.itemId ?? "all",
      payload.scheduledFor
    ].join("__");

    return this.dailyBatchQueue.add("daily-batch.execute", payload, {
      jobId,
      deduplication: {
        id: jobId
      }
    });
  }

  getDlq() {
    return this.dlq;
  }

  getQueue() {
    return this.queue;
  }

  getDailyBatchQueue() {
    return this.dailyBatchQueue;
  }

  async onModuleDestroy() {
    await this.queue.close();
    await this.dlq.close();
    await this.dailyBatchQueue.close();
    await this.connection.quit();
  }
}
