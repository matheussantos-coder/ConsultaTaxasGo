import { Injectable, Logger } from "@nestjs/common";
import { DailyBatchQueueService } from "../queues/daily-batch.queue";
import { DailyBatchService } from "../services/daily-batch/daily-batch.service";

@Injectable()
export class DailyBatchScheduler {
  private readonly logger = new Logger(DailyBatchScheduler.name);

  constructor(
    private readonly dailyBatchQueue: DailyBatchQueueService,
    private readonly dailyBatchService: DailyBatchService
  ) {}

  async start() {
    if (!this.isEnabled()) {
      await this.dailyBatchService.writeSchedulerStatus("disabled");
      this.logger.log("DAILY_BATCH_REPEATABLE_JOB_SKIPPED_DISABLED");
      return;
    }

    await this.dailyBatchQueue.registerRepeatable();
    await this.dailyBatchService.writeSchedulerStatus("enabled");
    this.logger.log("DAILY_BATCH_REPEATABLE_JOB_REGISTERED");
  }

  private isEnabled() {
    return (process.env.DAILY_BATCH_ENABLED ?? "false").trim().toLowerCase() === "true";
  }
}
