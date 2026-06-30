import { Injectable, OnModuleDestroy } from "@nestjs/common";
import { Queue } from "bullmq";
import IORedis from "ioredis";
import { DAILY_BATCH_JOB, DAILY_BATCH_MANUAL_JOB, DAILY_BATCH_QUEUE, DailyBatchJobPayload } from "@fiscal/shared";

@Injectable()
export class DailyBatchQueueService implements OnModuleDestroy {
  private readonly connection = new IORedis(process.env.REDIS_URL ?? "redis://localhost:6379", {
    maxRetriesPerRequest: null
  });

  private readonly queue = new Queue<DailyBatchJobPayload>(
    process.env.DAILY_BATCH_QUEUE_NAME ?? DAILY_BATCH_QUEUE,
    {
      connection: this.connection,
      defaultJobOptions: {
        attempts: 2,
        backoff: {
          type: "exponential",
          delay: 5000
        },
        removeOnComplete: 50,
        removeOnFail: 200
      }
    }
  );

  getQueue() {
    return this.queue;
  }

  async registerRepeatable() {
    await this.removeUnsafeRepeatables();

    const schedulerId = process.env.DAILY_BATCH_JOB_ID ?? DAILY_BATCH_JOB;
    const repeat = {
      pattern: process.env.DAILY_BATCH_CRON ?? "0 10 * * *",
      tz: process.env.DAILY_BATCH_TIMEZONE ?? "America/Sao_Paulo"
    };

    if (typeof this.queue.upsertJobScheduler === "function") {
      return this.queue.upsertJobScheduler(schedulerId, repeat, {
        name: DAILY_BATCH_JOB,
        data: {
          trigger: "scheduled"
        }
      });
    }

    return this.queue.add(
      DAILY_BATCH_JOB,
      {
        trigger: "scheduled"
      },
      {
        jobId: schedulerId,
        repeat
      }
    );
  }

  async enqueueManual(force = false) {
    return this.queue.add(
      DAILY_BATCH_MANUAL_JOB,
      {
        trigger: "manual",
        dryRun: true,
        force
      },
      {
        jobId: `${DAILY_BATCH_MANUAL_JOB}-${Date.now()}`
      }
    );
  }

  async counts() {
    const [waiting, failed, completed] = await Promise.all([
      this.queue.getWaitingCount(),
      this.queue.getFailedCount(),
      this.queue.getCompletedCount()
    ]);
    return { waiting, failed, completed };
  }

  async repeatableJobs() {
    if (typeof this.queue.getJobSchedulers === "function") {
      return this.queue.getJobSchedulers();
    }

    return this.queue.getRepeatableJobs();
  }

  private async removeUnsafeRepeatables() {
    const scheduledName = process.env.DAILY_BATCH_JOB_ID ?? DAILY_BATCH_JOB;
    const repeatables = await this.repeatableJobs();

    for (const item of repeatables as Array<Record<string, unknown>>) {
      const name = String(item.name ?? "");
      const templateData = (item.template as { data?: Record<string, unknown> } | undefined)?.data ?? {};
      const hasUnsafeDryRun = Object.prototype.hasOwnProperty.call(templateData, "dryRun");

      if (!hasUnsafeDryRun || (name !== DAILY_BATCH_JOB && name !== scheduledName)) {
        continue;
      }

      if (typeof this.queue.removeJobScheduler === "function") {
        await this.queue.removeJobScheduler(name).catch(() => undefined);
      }

      const key = String(item.key ?? "");
      if (key) {
        await this.queue.removeRepeatableByKey(key).catch(() => undefined);
      }
    }
  }

  private readBoolean(key: string, fallback: boolean) {
    const value = process.env[key]?.trim().toLowerCase();
    return value ? value === "true" : fallback;
  }

  async onModuleDestroy() {
    await this.queue.close();
    await this.connection.quit();
  }
}
