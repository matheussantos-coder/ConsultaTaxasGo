import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { Job, QueueEvents, Worker } from "bullmq";
import IORedis from "ioredis";
import { CONSULTATION_QUEUE, ConsultationJobPayload } from "@fiscal/shared";
import { PlaywrightBrowserService } from "@fiscal/provider-goiania";
import { ConsultationExecutionService } from "../services/execution/consultation-execution.service";

@Injectable()
export class ConsultationProcessor implements OnModuleDestroy {
  private readonly logger = new Logger(ConsultationProcessor.name);
  private lastJob: {
    consultationId: string;
    jobId: string | undefined;
    startedAt: string;
    completedAt?: string;
    failedAt?: string;
  } | null = null;
  private lastError: {
    consultationId: string;
    jobId: string | undefined;
    message: string;
    occurredAt: string;
  } | null = null;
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
      concurrency: this.readConcurrency()
    }
  );

  constructor(
    private readonly consultationExecutionService: ConsultationExecutionService,
    private readonly browserService: PlaywrightBrowserService
  ) {}

  start() {
    this.logger.log("Consultation worker started");
  }

  async process(job: Job<ConsultationJobPayload>) {
    this.lastJob = {
      consultationId: job.data.consultationId,
      jobId: job.id,
      startedAt: new Date().toISOString()
    };
    const before = await this.browserService.measureChromiumProcesses();
    this.logger.log({
      message: "Chromium process snapshot before consultation job",
      consultationId: job.data.consultationId,
      jobId: job.id,
      chromium: before
    });

    try {
      await this.consultationExecutionService.execute(job.data.consultationId);
      this.lastJob = {
        ...this.lastJob,
        consultationId: job.data.consultationId,
        jobId: job.id,
        completedAt: new Date().toISOString()
      };
    } catch (error) {
      this.lastError = {
        consultationId: job.data.consultationId,
        jobId: job.id,
        message: error instanceof Error ? error.message : String(error),
        occurredAt: new Date().toISOString()
      };
      this.lastJob = {
        ...this.lastJob,
        consultationId: job.data.consultationId,
        jobId: job.id,
        failedAt: new Date().toISOString()
      };
      throw error;
    } finally {
      const after = await this.browserService.measureChromiumProcesses();
      this.logger.log({
        message: "Chromium process snapshot after consultation job",
        consultationId: job.data.consultationId,
        jobId: job.id,
        chromium: after
      });
      const recycle = await this.browserService.recycleSharedBrowserIfNeeded(`job:${job.data.consultationId}`);
      this.logger.log({
        message: "Playwright shared browser recycle check completed",
        consultationId: job.data.consultationId,
        jobId: job.id,
        recycle
      });
    }
  }

  async onModuleDestroy() {
    await this.worker.close();
    await this.queueEvents.close();
    await this.connection.quit();
  }

  private readConcurrency() {
    const configured = Number(process.env.CONSULTATION_WORKER_CONCURRENCY ?? "5");
    return Number.isInteger(configured) && configured > 0 ? configured : 5;
  }

  getRuntimeStatus() {
    return {
      lastJob: this.lastJob,
      lastError: this.lastError,
      workerConcurrency: this.readConcurrency()
    };
  }
}
