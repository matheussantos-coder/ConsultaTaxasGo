import { createServer, Server } from "http";
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { WORKER_HEARTBEAT_STALE_MS } from "@fiscal/shared";
import { ConsultationProcessor } from "../processors/consultation.processor";
import { ConsultationQueueService } from "./execution/consultation-queue.service";
import { PrismaService } from "./prisma.service";
import { WorkerIdentityService } from "./worker-identity.service";

@Injectable()
export class WorkerHealthServerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WorkerHealthServerService.name);
  private server: Server | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly queueService: ConsultationQueueService,
    private readonly processor: ConsultationProcessor,
    private readonly workerIdentity: WorkerIdentityService
  ) {}

  onModuleInit() {
    const port = this.readPort();
    this.server = createServer(async (_request, response) => {
      try {
        const status = await this.getStatus();
        response.statusCode = status.healthy ? 200 : 503;
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify(status));
      } catch (error) {
        response.statusCode = 503;
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({
          healthy: false,
          error: error instanceof Error ? error.message : String(error)
        }));
      }
    });
    this.server.listen(port, "0.0.0.0", () => {
      this.logger.log(`Worker health server listening on ${port}`);
    });
  }

  async onModuleDestroy() {
    await new Promise<void>((resolve) => {
      if (!this.server) {
        resolve();
        return;
      }

      this.server.close(() => resolve());
    });
  }

  private async getStatus() {
    const [heartbeat, queueCounts, dlqCounts, dailyBatchCounts] = await Promise.all([
      this.prisma.workerHeartbeat.findUnique({
        where: {
          workerId: this.workerIdentity.workerId
        }
      }),
      this.queueService.getQueue().getJobCounts("waiting", "active", "delayed", "completed", "failed"),
      this.queueService.getDlq().getJobCounts("waiting", "active", "delayed", "completed", "failed"),
      this.queueService.getDailyBatchQueue().getJobCounts("waiting", "active", "delayed", "completed", "failed")
    ]);
    const now = Date.now();
    const heartbeatAgeMs = heartbeat ? now - heartbeat.lastSeenAt.getTime() : null;
    const heartbeatFresh = heartbeatAgeMs !== null && heartbeatAgeMs <= WORKER_HEARTBEAT_STALE_MS;

    return {
      healthy: heartbeatFresh,
      service: process.env.SERVICE_NAME_WORKER ?? "fiscal-worker",
      workerId: this.workerIdentity.workerId,
      generatedAt: new Date().toISOString(),
      heartbeat: {
        lastSeenAt: heartbeat?.lastSeenAt.toISOString() ?? null,
        ageMs: heartbeatAgeMs,
        fresh: heartbeatFresh
      },
      queues: {
        consultation: queueCounts,
        dlq: dlqCounts,
        dailyBatch: dailyBatchCounts
      },
      runtime: this.processor.getRuntimeStatus()
    };
  }

  private readPort() {
    const value = Number(process.env.WORKER_HEALTH_PORT ?? "3002");
    return Number.isInteger(value) && value > 0 ? value : 3002;
  }
}
