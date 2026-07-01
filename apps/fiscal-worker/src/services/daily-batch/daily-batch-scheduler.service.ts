import { randomUUID } from "node:crypto";
import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { DailyBatchRunStatus, WorkspaceStatus } from "@prisma/client";
import { DistributedLockService } from "../locking/distributed-lock.service";
import { PrismaService } from "../prisma.service";
import { ConsultationQueueService } from "../execution/consultation-queue.service";
import { DailyBatchScheduleService } from "./daily-batch-schedule.service";

@Injectable()
export class DailyBatchSchedulerService implements OnModuleDestroy {
  private readonly logger = new Logger(DailyBatchSchedulerService.name);
  private interval: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly queueService: ConsultationQueueService,
    private readonly lockService: DistributedLockService,
    private readonly scheduleService: DailyBatchScheduleService
  ) {}

  start() {
    const config = this.scheduleService.readConfig();
    if (!config.enabled) {
      this.logger.log("Daily batch scheduler disabled");
      return;
    }

    this.logger.log({
      message: "Daily batch scheduler enabled",
      cron: config.cron,
      timezone: config.timezone
    });

    void this.tick();
    this.interval = setInterval(() => {
      void this.tick();
    }, this.readTickMs());
  }

  async tick(now = new Date()) {
    const config = this.scheduleService.readConfig();
    if (!config.enabled) {
      return;
    }

    const window = this.scheduleService.getCurrentWindow(now, config);
    if (!window.due) {
      return;
    }

    const token = randomUUID();
    const lockKey = `daily-batch-scheduler:${window.localDate}:${config.cron}:${config.timezone}`;
    const acquired = await this.lockService.acquire(lockKey, token, this.readLockMs());
    if (!acquired) {
      return;
    }

    try {
      const workspaces = await this.prisma.workspace.findMany({
        where: {
          status: WorkspaceStatus.ACTIVE
        },
        select: {
          id: true,
          tenantId: true
        }
      });

      for (const workspace of workspaces) {
        const existing = await this.prisma.dailyBatchRun.findUnique({
          where: {
            tenantId_workspaceId_scheduledFor: {
              tenantId: workspace.tenantId,
              workspaceId: workspace.id,
              scheduledFor: window.scheduledFor
            }
          }
        });

        if (existing && existing.status !== DailyBatchRunStatus.FAILED) {
          continue;
        }

        await this.queueService.enqueueDailyBatch({
          trigger: "scheduled",
          tenantId: workspace.tenantId,
          workspaceId: workspace.id,
          scheduledFor: window.scheduledFor.toISOString(),
          correlationId: `daily-scheduled-${window.localDate}-${randomUUID().slice(0, 8)}`
        });
      }
    } finally {
      await this.lockService.release(lockKey, token);
    }
  }

  async onModuleDestroy() {
    if (this.interval) {
      clearInterval(this.interval);
    }
  }

  private readTickMs() {
    const configured = Number(process.env.DAILY_BATCH_SCHEDULER_TICK_MS ?? "60000");
    return Number.isFinite(configured) && configured >= 1000 ? configured : 60000;
  }

  private readLockMs() {
    const configured = Number(process.env.DAILY_BATCH_SCHEDULER_LOCK_MS ?? "120000");
    return Number.isFinite(configured) && configured >= 1000 ? configured : 120000;
  }
}
