import { Injectable, OnModuleDestroy } from "@nestjs/common";
import { Queue, QueueEvents } from "bullmq";
import IORedis from "ioredis";
import { EMAIL_DISPATCH_JOB, EMAIL_DISPATCH_QUEUE, EmailDispatchJobPayload } from "@fiscal/shared";

@Injectable()
export class EmailDispatchQueueService implements OnModuleDestroy {
  private readonly connection = new IORedis(process.env.REDIS_URL ?? "redis://localhost:6379", {
    maxRetriesPerRequest: null
  });
  private readonly queue = new Queue<EmailDispatchJobPayload>(
    process.env.EMAIL_DISPATCH_QUEUE_NAME ?? EMAIL_DISPATCH_QUEUE,
    {
      connection: this.connection,
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: "exponential",
          delay: 4000
        },
        removeOnComplete: 100,
        removeOnFail: 200
      }
    }
  );
  private readonly queueEvents = new QueueEvents(
    process.env.EMAIL_DISPATCH_QUEUE_NAME ?? EMAIL_DISPATCH_QUEUE,
    { connection: this.connection }
  );

  async enqueueSendTaxEmail(payload: EmailDispatchJobPayload) {
    return this.queue.add(EMAIL_DISPATCH_JOB, payload, {
      jobId: `${EMAIL_DISPATCH_JOB}:${payload.consultationId}:${Date.now()}`
    });
  }

  async waitForCompletion(jobId: string, timeoutMs = 120000) {
    const job = await this.queue.getJob(jobId);
    if (!job) {
      throw new Error("EMAIL_JOB_NOT_FOUND");
    }
    return job.waitUntilFinished(this.queueEvents, timeoutMs);
  }

  async counts() {
    const [waiting, failed, completed] = await Promise.all([
      this.queue.getWaitingCount(),
      this.queue.getFailedCount(),
      this.queue.getCompletedCount()
    ]);
    return { waiting, failed, completed };
  }

  async onModuleDestroy() {
    await this.queue.close();
    await this.queueEvents.close();
    await this.connection.quit();
  }
}
