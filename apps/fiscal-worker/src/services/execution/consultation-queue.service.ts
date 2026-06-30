import { randomUUID } from "node:crypto";
import { Injectable, OnModuleDestroy } from "@nestjs/common";
import { Queue } from "bullmq";
import IORedis from "ioredis";
import {
  CONSULTATION_DLQ_QUEUE,
  CONSULTATION_QUEUE,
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

interface EnqueueConsultationOptions {
  deduplicationSuffix?: string;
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

  async enqueueConsultation(
    payload: ConsultationJobPayload,
    delayMs = 0,
    options?: EnqueueConsultationOptions
  ) {
    const dedupeKey = [
      payload.tenantId,
      payload.workspaceId,
      payload.providerId,
      payload.municipalRegistration
    ].join("__");
    const dedupeIdBase = payload.attempt > 0 ? `${dedupeKey}__attempt_${payload.attempt}` : dedupeKey;
    const dedupeId = options?.deduplicationSuffix
      ? `${dedupeIdBase}__${options.deduplicationSuffix}`
      : dedupeIdBase;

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

  async removeJobsForConsultationIds(consultationIds: string[]) {
    if (!consultationIds.length) {
      return [];
    }

    const jobs = await this.queue.getJobs(["waiting", "active", "delayed", "paused", "prioritized"], 0, 5000, true);
    const related = jobs.filter((job) => consultationIds.includes(String(job.data?.consultationId ?? "")));
    const results = [];

    for (const job of related) {
      try {
        const state = await job.getState().catch(() => "unknown");
        const removed = await this.queue.remove(String(job.id));
        results.push({
          jobId: String(job.id),
          consultationId: String(job.data?.consultationId ?? ""),
          state,
          removed: removed === 1
        });
      } catch (error) {
        results.push({
          jobId: String(job.id),
          consultationId: String(job.data?.consultationId ?? ""),
          state: "unknown",
          removed: false,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }

    return results;
  }

  getDlq() {
    return this.dlq;
  }

  async onModuleDestroy() {
    await this.queue.close();
    await this.dlq.close();
    await this.connection.quit();
  }
}
