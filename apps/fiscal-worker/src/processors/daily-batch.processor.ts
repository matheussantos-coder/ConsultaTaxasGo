import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { Job, QueueEvents, Worker } from "bullmq";
import IORedis from "ioredis";
import { DAILY_BATCH_QUEUE, DailyBatchJobPayload } from "@fiscal/shared";
import { DailyBatchService } from "../services/daily-batch/daily-batch.service";

@Injectable()
export class DailyBatchProcessor implements OnModuleDestroy {
  private readonly logger = new Logger(DailyBatchProcessor.name);
  private readonly connection = new IORedis(process.env.REDIS_URL ?? "redis://localhost:6379", {
    maxRetriesPerRequest: null
  });
  private readonly queueEvents = new QueueEvents(process.env.DAILY_BATCH_QUEUE_NAME ?? DAILY_BATCH_QUEUE, {
    connection: this.connection
  });
  private readonly worker = new Worker<DailyBatchJobPayload>(
    process.env.DAILY_BATCH_QUEUE_NAME ?? DAILY_BATCH_QUEUE,
    (job) => this.process(job),
    {
      connection: this.connection,
      concurrency: 1
    }
  );

  constructor(private readonly dailyBatchService: DailyBatchService) {}

  start() {
    this.logger.log("Daily batch worker started");
  }

  async process(job: Job<DailyBatchJobPayload>) {
    return this.dailyBatchService.run(job.data);
  }

  async onModuleDestroy() {
    await this.worker.close();
    await this.queueEvents.close();
    await this.connection.quit();
  }
}
