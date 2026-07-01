import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import {
  WORKER_HEARTBEAT_INTERVAL_MS
} from "@fiscal/shared";
import { PrismaService } from "../prisma.service";
import { WorkerIdentityService } from "../worker-identity.service";

@Injectable()
export class WorkerHeartbeatService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WorkerHeartbeatService.name);
  private interval: NodeJS.Timeout | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly workerIdentity: WorkerIdentityService
  ) {}

  onModuleInit() {
    this.interval = setInterval(() => {
      void this.beat().catch((error) => {
        this.logger.error("Worker heartbeat failed", error instanceof Error ? error.stack : String(error));
      });
    }, WORKER_HEARTBEAT_INTERVAL_MS);

    void this.beat().catch((error) => {
      this.logger.error("Initial worker heartbeat failed", error instanceof Error ? error.stack : String(error));
    });
  }

  async beat() {
    await this.prisma.workerHeartbeat.upsert({
      where: {
        workerId: this.workerIdentity.workerId
      },
      update: {
        lastSeenAt: new Date(),
        service: this.workerIdentity.service,
        metadata: {
          pid: process.pid
        }
      },
      create: {
        workerId: this.workerIdentity.workerId,
        service: this.workerIdentity.service,
        lastSeenAt: new Date(),
        metadata: {
          pid: process.pid
        }
      }
    });
  }

  async onModuleDestroy() {
    if (this.interval) {
      clearInterval(this.interval);
    }

    try {
      await this.prisma.workerHeartbeat.delete({
        where: {
          workerId: this.workerIdentity.workerId
        }
      });
    } catch {
      this.logger.warn(`Failed to remove heartbeat for ${this.workerIdentity.workerId}`);
    }
  }
}
