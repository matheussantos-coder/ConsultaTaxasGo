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

@Injectable()
export class QueueService implements OnModuleDestroy {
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

    return this.queue.add("consultation.execute", payload, {
      delay: delayMs,
      jobId: `${dedupeKey}__${payload.attempt}__${Date.now()}`,
      deduplication: {
        id: dedupeId
      }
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

  async onModuleDestroy() {
    await this.queue.close();
    await this.dlq.close();
    await this.dailyBatchQueue.close();
    await this.connection.quit();
  }

  getQueue() {
    return this.queue;
  }

  getDlq() {
    return this.dlq;
  }

  getDailyBatchQueue() {
    return this.dailyBatchQueue;
  }
}
