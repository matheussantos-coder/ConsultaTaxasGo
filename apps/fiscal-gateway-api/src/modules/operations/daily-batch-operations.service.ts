import { randomUUID } from "node:crypto";
import { Injectable, NotFoundException } from "@nestjs/common";
import { DailyBatchItemStatus, DailyBatchRunStatus } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { QueueService } from "../queue/queue.service";

@Injectable()
export class DailyBatchOperationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queueService: QueueService
  ) {}

  async list(tenantId: string, workspaceId: string) {
    const runs = await this.prisma.dailyBatchRun.findMany({
      where: { tenantId, workspaceId },
      orderBy: { scheduledFor: "desc" },
      take: 20,
      include: {
        summaryEmails: {
          orderBy: { createdAt: "desc" },
          take: 1
        },
        items: {
          orderBy: [{ provider: "asc" }, { updatedAt: "desc" }],
          take: 50,
          include: {
            client: {
              select: {
                id: true,
                name: true
              }
            }
          }
        }
      }
    });

    return runs.map((run) => this.mapRun(run));
  }

  async getCurrent(tenantId: string, workspaceId: string) {
    const run = await this.prisma.dailyBatchRun.findFirst({
      where: { tenantId, workspaceId },
      orderBy: { scheduledFor: "desc" },
      include: {
        summaryEmails: {
          orderBy: { createdAt: "desc" },
          take: 1
        },
        items: {
          where: {
            status: {
              in: [
                DailyBatchItemStatus.FAILED,
                DailyBatchItemStatus.TIMEOUT,
                DailyBatchItemStatus.MANUAL_REVIEW_REQUIRED
              ]
            }
          },
          orderBy: {
            updatedAt: "desc"
          },
          take: 10,
          include: {
            client: {
              select: {
                id: true,
                name: true
              }
            }
          }
        }
      }
    });

    return run ? this.mapRun(run) : null;
  }

  async startManual(input: { tenantId: string; workspaceId: string; requestedBy?: string }) {
    const scheduledFor = new Date();
    const job = await this.queueService.enqueueDailyBatch({
      trigger: "manual",
      tenantId: input.tenantId,
      workspaceId: input.workspaceId,
      scheduledFor: scheduledFor.toISOString(),
      requestedBy: input.requestedBy,
      correlationId: `daily-manual-${randomUUID().slice(0, 12)}`
    });

    return {
      enqueued: true,
      jobId: job.id,
      scheduledFor: scheduledFor.toISOString()
    };
  }

  async reprocessItem(input: {
    tenantId: string;
    workspaceId: string;
    itemId: string;
    requestedBy?: string;
  }) {
    const item = await this.prisma.dailyBatchItem.findFirst({
      where: {
        id: input.itemId,
        tenantId: input.tenantId,
        workspaceId: input.workspaceId
      }
    });

    if (!item) {
      throw new NotFoundException("Item de lote nao encontrado");
    }

    const job = await this.queueService.enqueueDailyBatch({
      trigger: "reprocess-item",
      tenantId: input.tenantId,
      workspaceId: input.workspaceId,
      scheduledFor: new Date().toISOString(),
      requestedBy: input.requestedBy,
      batchId: item.batchId,
      itemId: item.id,
      correlationId: `daily-reprocess-item-${randomUUID().slice(0, 12)}`
    });

    return {
      enqueued: true,
      jobId: job.id,
      itemId: item.id,
      batchId: item.batchId
    };
  }

  async reprocessErrors(input: {
    tenantId: string;
    workspaceId: string;
    batchId: string;
    requestedBy?: string;
  }) {
    const run = await this.prisma.dailyBatchRun.findFirst({
      where: {
        id: input.batchId,
        tenantId: input.tenantId,
        workspaceId: input.workspaceId
      }
    });

    if (!run) {
      throw new NotFoundException("Lote diario nao encontrado");
    }

    const job = await this.queueService.enqueueDailyBatch({
      trigger: "reprocess-errors",
      tenantId: input.tenantId,
      workspaceId: input.workspaceId,
      scheduledFor: new Date().toISOString(),
      requestedBy: input.requestedBy,
      batchId: run.id,
      correlationId: `daily-reprocess-errors-${randomUUID().slice(0, 12)}`
    });

    return {
      enqueued: true,
      jobId: job.id,
      batchId: run.id
    };
  }

  private mapRun(run: {
    id: string;
    scheduledFor: Date;
    startedAt: Date | null;
    finishedAt: Date | null;
    status: DailyBatchRunStatus;
    provider: string;
    city: string;
    totalItems: number;
    successCount: number;
    failedCount: number;
    timeoutCount: number;
    manualReviewCount: number;
    skippedCount: number;
    pendingCount: number;
    errorSummary: unknown;
    createdAt: Date;
    updatedAt: Date;
    items?: Array<{
      id: string;
      clientId: string;
      provider: string;
      city: string | null;
      status: DailyBatchItemStatus;
      consultationId: string | null;
      errorCode: string | null;
      errorMessage: string | null;
      attempts: number;
      startedAt: Date | null;
      finishedAt: Date | null;
      manualReviewRequired: boolean;
      client?: {
        id: string;
        name: string;
      };
    }>;
    summaryEmails?: Array<{
      id: string;
      status: string;
      toEmails: unknown;
      ccEmails: unknown;
      generatedAt: Date;
      sentAt: Date | null;
      errorCode: string | null;
      errorMessage: string | null;
      automatic: boolean;
    }>;
  }) {
    return {
      id: run.id,
      scheduledFor: run.scheduledFor.toISOString(),
      startedAt: run.startedAt?.toISOString() ?? null,
      finishedAt: run.finishedAt?.toISOString() ?? null,
      status: run.status,
      provider: run.provider,
      city: run.city,
      totalItems: run.totalItems,
      successCount: run.successCount,
      failedCount: run.failedCount,
      timeoutCount: run.timeoutCount,
      manualReviewCount: run.manualReviewCount,
      skippedCount: run.skippedCount,
      pendingCount: run.pendingCount,
      errorSummary: run.errorSummary,
      createdAt: run.createdAt.toISOString(),
      updatedAt: run.updatedAt.toISOString(),
      summaryEmail: run.summaryEmails?.[0] ? {
        id: run.summaryEmails[0].id,
        status: run.summaryEmails[0].status,
        to: run.summaryEmails[0].toEmails,
        cc: run.summaryEmails[0].ccEmails,
        generatedAt: run.summaryEmails[0].generatedAt.toISOString(),
        sentAt: run.summaryEmails[0].sentAt?.toISOString() ?? null,
        errorCode: run.summaryEmails[0].errorCode,
        errorMessage: run.summaryEmails[0].errorMessage,
        automatic: run.summaryEmails[0].automatic
      } : null,
      items: run.items?.map((item) => ({
        id: item.id,
        clientId: item.clientId,
        clientName: item.client?.name ?? null,
        provider: item.provider,
        city: item.city,
        status: item.status,
        consultationId: item.consultationId,
        errorCode: item.errorCode,
        errorMessage: item.errorMessage,
        attempts: item.attempts,
        startedAt: item.startedAt?.toISOString() ?? null,
        finishedAt: item.finishedAt?.toISOString() ?? null,
        manualReviewRequired: item.manualReviewRequired
      })) ?? []
    };
  }
}
