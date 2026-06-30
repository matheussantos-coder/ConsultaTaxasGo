import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { Job, QueueEvents, Worker } from "bullmq";
import IORedis from "ioredis";
import { CONSULTATION_QUEUE, ConsultationJobPayload } from "@fiscal/shared";
import { ConsultationExecutionService } from "../services/execution/consultation-execution.service";

@Injectable()
export class ConsultationProcessor implements OnModuleDestroy {
  private readonly logger = new Logger(ConsultationProcessor.name);
  private readonly concurrency = this.readConcurrency();
  private readonly connection = new IORedis(process.env.REDIS_URL ?? "redis://localhost:6379", {
    maxRetriesPerRequest: null
  });
  private readonly queueEvents = new QueueEvents(CONSULTATION_QUEUE, {
    connection: this.connection
  });
  private readonly worker = new Worker<ConsultationJobPayload>(
    CONSULTATION_QUEUE,
    (job) => this.process(job),
    {
      connection: this.connection,
      concurrency: this.concurrency
    }
  );

  constructor(
    private readonly consultationExecutionService: ConsultationExecutionService
  ) {}

  start() {
    this.logger.log(`Consultation worker started with concurrency=${this.concurrency}`);
  }

  async process(job: Job<ConsultationJobPayload>) {
    await this.consultationExecutionService.execute(job.data.consultationId);
  }

  async onModuleDestroy() {
    await this.worker.close();
    await this.queueEvents.close();
    await this.connection.quit();
  }

  private readConcurrency() {
    const raw = Number(process.env.CONSULTATION_WORKER_CONCURRENCY ?? "1");
    if (!Number.isFinite(raw) || raw <= 0) {
      return 1;
    }
    return Math.trunc(raw);
  }
}
