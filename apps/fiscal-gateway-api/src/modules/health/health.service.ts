import { Injectable } from "@nestjs/common";
import { QueueService } from "../queue/queue.service";
import { PrismaService } from "../prisma/prisma.service";

@Injectable()
export class HealthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queueService: QueueService
  ) {}

  health() {
    return {
      status: "ok",
      service: process.env.SERVICE_NAME_API ?? "fiscal-gateway-api"
    };
  }

  async ready() {
    await this.prisma.$queryRaw`SELECT 1`;
    await this.queueService.getQueue().waitUntilReady();

    return {
      status: "ready",
      checks: {
        postgres: "up",
        redis: "up",
        bullmq: "up"
      }
    };
  }
}
