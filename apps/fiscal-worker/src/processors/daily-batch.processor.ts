import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { Job, Worker } from "bullmq";
import IORedis from "ioredis";
import { DAILY_BATCH_QUEUE, DailyBatchJobPayload } from "@fiscal/shared";
import { DailyBatchProcessorService } from "../services/daily-batch/daily-batch-processor.service";

@Injectable()
export class DailyBatchProcessor implements OnModuleDestroy {
  private readonly logger = new Logger(DailyBatchProcessor.name);
  private readonly connection = new IORedis(process.env.REDIS_URL ?? "redis://localhost:6379", {
    maxRetriesPerRequest: null
  });
  private readonly worker = new Worker<DailyBatchJobPayload>(
    DAILY_BATCH_QUEUE,
    (job) => this.process(job),
    {
      connection: this.connection,
      concurrency: 1
    }
  );

  constructor(private readonly dailyBatchProcessorService: DailyBatchProcessorService) {}

  start() {
    this.logger.log("Daily batch worker started");
  }

  async process(job: Job<DailyBatchJobPayload>) {
    this.logger.log({
      message: "Daily batch job started",
      jobId: job.id,
      trigger: job.data.trigger,
      scheduledFor: job.data.scheduledFor,
      batchId: job.data.batchId,
      itemId: job.data.itemId
    });

    await this.dailyBatchProcessorService.process(job.data);

    this.logger.log({
      message: "Daily batch job completed",
      jobId: job.id,
      trigger: job.data.trigger,
      scheduledFor: job.data.scheduledFor,
      batchId: job.data.batchId,
      itemId: job.data.itemId
    });
  }

  async onModuleDestroy() {
    await this.worker.close();
    await this.connection.quit();
  }
}
