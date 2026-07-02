import { randomUUID } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import {
  ConsultationStatus,
  DailyBatchItemStatus,
  DailyBatchRunStatus,
  Prisma
} from "@prisma/client";
import {
  DAILY_BATCH_ITEM_STATUSES,
  DAILY_BATCH_PROVIDER_CITIES,
  DAILY_BATCH_PROVIDER_ORDER,
  DAILY_BATCH_RUN_STATUSES,
  DailyBatchJobPayload,
  isConsultationActiveStatus
} from "@fiscal/shared";
import { PrismaService } from "../prisma.service";
import { ConsultationQueueService } from "../execution/consultation-queue.service";
import { DailyBatchSummaryEmailService } from "./daily-batch-summary-email.service";

const TERMINAL_ITEM_STATUSES = [
  DailyBatchItemStatus.SUCCESS,
  DailyBatchItemStatus.FAILED,
  DailyBatchItemStatus.SKIPPED,
  DailyBatchItemStatus.TIMEOUT,
  DailyBatchItemStatus.MANUAL_REVIEW_REQUIRED
];

const ERROR_ITEM_STATUSES = [
  DailyBatchItemStatus.FAILED,
  DailyBatchItemStatus.TIMEOUT,
  DailyBatchItemStatus.MANUAL_REVIEW_REQUIRED
] as DailyBatchItemStatus[];

@Injectable()
export class DailyBatchProcessorService {
  private readonly logger = new Logger(DailyBatchProcessorService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queueService: ConsultationQueueService,
    private readonly summaryEmailService: DailyBatchSummaryEmailService
  ) {}

  async process(payload: DailyBatchJobPayload) {
    if (payload.trigger === "reprocess-item") {
      await this.reprocessItem(payload);
      return;
    }

    if (payload.trigger === "reprocess-errors") {
      await this.reprocessErrors(payload);
      return;
    }

    const run = await this.createOrResumeRun(payload);
    await this.processRun(run.id);
  }

  async createOrResumeRun(payload: DailyBatchJobPayload) {
    const scheduledFor = new Date(payload.scheduledFor);
    const existing = await this.prisma.dailyBatchRun.findUnique({
      where: {
        tenantId_workspaceId_scheduledFor: {
          tenantId: payload.tenantId,
          workspaceId: payload.workspaceId,
          scheduledFor
        }
      }
    });

    if (existing) {
      return existing;
    }

    return this.prisma.dailyBatchRun.create({
      data: {
        tenantId: payload.tenantId,
        workspaceId: payload.workspaceId,
        scheduledFor,
        status: DailyBatchRunStatus.SCHEDULED,
        provider: DAILY_BATCH_PROVIDER_ORDER.join(","),
        city: "Aparecida de Goiânia -> Goiânia",
        metadata: {
          trigger: payload.trigger,
          requestedBy: payload.requestedBy ?? null,
          correlationId: payload.correlationId,
          providerOrder: DAILY_BATCH_PROVIDER_ORDER
        }
      }
    });
  }

  async processRun(batchId: string) {
    const run = await this.prisma.dailyBatchRun.findUnique({
      where: { id: batchId }
    });

    if (!run) {
      throw new Error(`Daily batch run ${batchId} not found`);
    }

    await this.prisma.dailyBatchRun.update({
      where: { id: batchId },
      data: {
        status: DailyBatchRunStatus.RUNNING,
        startedAt: run.startedAt ?? new Date(),
        errorSummary: Prisma.JsonNull
      }
    });

    try {
      await this.ensureItems(batchId);

      for (const providerCode of DAILY_BATCH_PROVIDER_ORDER) {
        await this.enqueueProviderItems(batchId, providerCode);
        await this.waitProviderTerminal(batchId, providerCode);
      }

      await this.refreshRunCounters(batchId);
    } catch (error) {
      await this.prisma.dailyBatchRun.update({
        where: { id: batchId },
        data: {
          status: DailyBatchRunStatus.FAILED,
          finishedAt: new Date(),
          errorSummary: this.toErrorSummary("BATCH_STRUCTURAL_FAILURE", error)
        }
      });
      throw error;
    } finally {
      if (this.summaryEmailService.isAutomaticEnabled()) {
        try {
          await this.summaryEmailService.send(batchId, { automatic: true });
        } catch (error) {
          this.logger.error({
            message: "Daily batch completed but summary email failed",
            batchId,
            error: error instanceof Error ? error.message : String(error)
          });
        }
      }
    }
  }

  private async ensureItems(batchId: string) {
    const run = await this.prisma.dailyBatchRun.findUniqueOrThrow({ where: { id: batchId } });
    let total = 0;

    for (const providerCode of DAILY_BATCH_PROVIDER_ORDER) {
      const maxClientsPerCity = this.resolveMaxClientsPerCity();
      const accounts = await this.prisma.clientProviderAccount.findMany({
        where: {
          tenantId: run.tenantId,
          workspaceId: run.workspaceId,
          status: "ACTIVE",
          provider: {
            code: providerCode,
            status: "ACTIVE"
          },
          client: {
            status: "ACTIVE"
          },
          metadata: {
            path: ["dailyConsultation", "enabled"],
            equals: true
          }
        },
        include: {
          client: true,
          provider: true
        },
        orderBy: {
          createdAt: "asc"
        },
        ...(maxClientsPerCity > 0 ? { take: maxClientsPerCity } : {})
      });

      for (const account of accounts) {
        await this.prisma.dailyBatchItem.upsert({
          where: {
            batchId_clientId_provider: {
              batchId,
              clientId: account.clientId,
              provider: providerCode
            }
          },
          update: {
            tenantId: run.tenantId,
            workspaceId: run.workspaceId,
            providerId: account.providerId,
            clientProviderAccountId: account.id,
            city: DAILY_BATCH_PROVIDER_CITIES[providerCode],
            metadata: {
              municipalRegistrationMasked: this.maskIdentifier(account.municipalRegistration),
              maxClientsPerCity: maxClientsPerCity || null
            }
          },
          create: {
            batchId,
            tenantId: run.tenantId,
            workspaceId: run.workspaceId,
            clientId: account.clientId,
            providerId: account.providerId,
            clientProviderAccountId: account.id,
            provider: providerCode,
            city: DAILY_BATCH_PROVIDER_CITIES[providerCode],
            status: DailyBatchItemStatus.PENDING,
            metadata: {
              municipalRegistrationMasked: this.maskIdentifier(account.municipalRegistration),
              maxClientsPerCity: maxClientsPerCity || null
            }
          }
        });
        total += 1;
      }
    }

    await this.prisma.dailyBatchRun.update({
      where: { id: batchId },
      data: {
        totalItems: total,
        pendingCount: total
      }
    });
  }

  private resolveMaxClientsPerCity() {
    const value = Number(process.env.DAILY_BATCH_MAX_CLIENTS_PER_CITY ?? "0");
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  }

  private async enqueueProviderItems(batchId: string, providerCode: string) {
    const items = await this.prisma.dailyBatchItem.findMany({
      where: {
        batchId,
        provider: providerCode,
        status: {
          in: [DailyBatchItemStatus.PENDING, ...ERROR_ITEM_STATUSES]
        }
      },
      include: {
        clientProviderAccount: true
      },
      orderBy: {
        createdAt: "asc"
      }
    });

    for (const item of items) {
      try {
        if (!item.clientProviderAccount) {
          await this.markManualReview(item.id, "ACCOUNT_MISSING", "Vinculo municipal ausente");
          continue;
        }

        const activeDuplicate = await this.prisma.consultation.findFirst({
          where: {
            tenantId: item.tenantId,
            workspaceId: item.workspaceId,
            providerId: item.providerId,
            municipalRegistration: item.clientProviderAccount.municipalRegistration,
            status: {
              in: Object.values(ConsultationStatus).filter((status) => isConsultationActiveStatus(status))
            }
          }
        });

        if (activeDuplicate) {
          await this.prisma.dailyBatchItem.update({
            where: { id: item.id },
            data: {
              status: DailyBatchItemStatus.SKIPPED,
              consultationId: activeDuplicate.id,
              errorCode: "ACTIVE_CONSULTATION_EXISTS",
              errorMessage: "Consulta ativa ja existe para esta inscricao",
              finishedAt: new Date(),
              manualReviewRequired: false
            }
          });
          await this.refreshRunCounters(batchId);
          continue;
        }

        const consultation = await this.prisma.consultation.create({
          data: {
            tenantId: item.tenantId,
            workspaceId: item.workspaceId,
            providerId: item.providerId,
            correlationId: `daily-${batchId}-${item.id}-${randomUUID().slice(0, 8)}`,
            municipalRegistration: item.clientProviderAccount.municipalRegistration,
            status: ConsultationStatus.QUEUED,
            metadata: {
              dailyBatchRunId: batchId,
              dailyBatchItemId: item.id,
              clientId: item.clientId,
              clientProviderAccountId: item.clientProviderAccountId,
              providerOrder: DAILY_BATCH_PROVIDER_ORDER
            }
          }
        });

        const attempts = item.attempts + 1;
        await this.prisma.dailyBatchItem.update({
          where: { id: item.id },
          data: {
            status: DailyBatchItemStatus.QUEUED,
            consultationId: consultation.id,
            errorCode: null,
            errorMessage: null,
            attempts,
            startedAt: new Date(),
            finishedAt: null,
            manualReviewRequired: false
          }
        });

        await this.queueService.enqueueConsultation({
          consultationId: consultation.id,
          tenantId: item.tenantId,
          workspaceId: item.workspaceId,
          providerId: item.providerId,
          providerCode,
          correlationId: consultation.correlationId,
          municipalRegistration: item.clientProviderAccount.municipalRegistration,
          attempt: 0
        });
      } catch (error) {
        this.logger.error({
          message: "Daily batch item enqueue failed",
          provider: providerCode,
          batchId,
          itemId: item.id,
          error: error instanceof Error ? error.message : String(error)
        });
        await this.markManualReview(item.id, "ITEM_ENQUEUE_FAILED", error);
      } finally {
        await this.refreshRunCounters(batchId);
      }
    }
  }

  private async waitProviderTerminal(batchId: string, providerCode: string) {
    const timeoutMs = Number(process.env.DAILY_BATCH_PROVIDER_WAIT_TIMEOUT_MS ?? "21600000");
    const pollMs = Number(process.env.DAILY_BATCH_PROVIDER_POLL_MS ?? "5000");
    const deadline = Date.now() + Math.max(timeoutMs, 1000);

    while (Date.now() < deadline) {
      const remaining = await this.prisma.dailyBatchItem.count({
        where: {
          batchId,
          provider: providerCode,
          status: {
            notIn: TERMINAL_ITEM_STATUSES
          }
        }
      });

      if (remaining === 0) {
        return;
      }

      await new Promise((resolve) => setTimeout(resolve, Math.max(pollMs, 250)));
    }

    await this.prisma.dailyBatchItem.updateMany({
      where: {
        batchId,
        provider: providerCode,
        status: {
          notIn: TERMINAL_ITEM_STATUSES
        }
      },
      data: {
        status: DailyBatchItemStatus.MANUAL_REVIEW_REQUIRED,
        manualReviewRequired: true,
        errorCode: "PROVIDER_BATCH_WAIT_TIMEOUT",
        errorMessage: "Tempo maximo aguardando conclusao do provider excedido",
        finishedAt: new Date()
      }
    });
    await this.refreshRunCounters(batchId);
  }

  private async reprocessItem(payload: DailyBatchJobPayload) {
    if (!payload.itemId) {
      throw new Error("itemId is required for reprocess-item");
    }

    const item = await this.prisma.dailyBatchItem.update({
      where: { id: payload.itemId },
      data: {
        status: DailyBatchItemStatus.PENDING,
        errorCode: null,
        errorMessage: null,
        manualReviewRequired: false,
        finishedAt: null
      }
    });

    await this.enqueueProviderItems(item.batchId, item.provider);
  }

  private async reprocessErrors(payload: DailyBatchJobPayload) {
    if (!payload.batchId) {
      throw new Error("batchId is required for reprocess-errors");
    }

    await this.prisma.dailyBatchItem.updateMany({
      where: {
        batchId: payload.batchId,
        status: {
          in: ERROR_ITEM_STATUSES
        }
      },
      data: {
        status: DailyBatchItemStatus.PENDING,
        errorCode: null,
        errorMessage: null,
        manualReviewRequired: false,
        finishedAt: null
      }
    });

    for (const providerCode of DAILY_BATCH_PROVIDER_ORDER) {
      await this.enqueueProviderItems(payload.batchId, providerCode);
      await this.waitProviderTerminal(payload.batchId, providerCode);
    }
  }

  async markConsultationProcessing(consultationId: string) {
    await this.prisma.dailyBatchItem.updateMany({
      where: { consultationId },
      data: {
        status: DailyBatchItemStatus.PROCESSING,
        startedAt: new Date()
      }
    });
  }

  async markConsultationTerminal(input: {
    consultationId: string;
    status: ConsultationStatus;
    errorCode?: string;
    errorMessage?: string | null;
  }) {
    const itemStatus = this.mapConsultationStatus(input.status);
    const updated = await this.prisma.dailyBatchItem.updateMany({
      where: { consultationId: input.consultationId },
      data: {
        status: itemStatus,
        errorCode: input.errorCode ?? null,
        errorMessage: input.errorMessage ? this.safeMessage(input.errorMessage) : null,
        manualReviewRequired: itemStatus === DailyBatchItemStatus.MANUAL_REVIEW_REQUIRED,
        finishedAt: new Date()
      }
    });

    if (!updated.count) {
      return;
    }

    const item = await this.prisma.dailyBatchItem.findFirst({
      where: { consultationId: input.consultationId },
      select: { batchId: true }
    });
    if (item) {
      await this.refreshRunCounters(item.batchId);
    }
  }

  async refreshRunCounters(batchId: string) {
    const items = await this.prisma.dailyBatchItem.findMany({
      where: { batchId },
      select: {
        status: true,
        errorCode: true,
        errorMessage: true,
        provider: true,
        clientId: true,
        consultationId: true,
        updatedAt: true
      }
    });

    const counts = {
      totalItems: items.length,
      successCount: 0,
      failedCount: 0,
      timeoutCount: 0,
      manualReviewCount: 0,
      skippedCount: 0,
      pendingCount: 0
    };

    for (const item of items) {
      if (item.status === DAILY_BATCH_ITEM_STATUSES.SUCCESS) counts.successCount += 1;
      else if (item.status === DAILY_BATCH_ITEM_STATUSES.FAILED) counts.failedCount += 1;
      else if (item.status === DAILY_BATCH_ITEM_STATUSES.TIMEOUT) counts.timeoutCount += 1;
      else if (item.status === DAILY_BATCH_ITEM_STATUSES.MANUAL_REVIEW_REQUIRED) counts.manualReviewCount += 1;
      else if (item.status === DAILY_BATCH_ITEM_STATUSES.SKIPPED) counts.skippedCount += 1;
      else counts.pendingCount += 1;
    }

    const terminal = counts.pendingCount === 0 && counts.totalItems > 0;
    const hasErrors = counts.failedCount + counts.timeoutCount + counts.manualReviewCount > 0;
    const status = terminal
      ? hasErrors
        ? DailyBatchRunStatus.COMPLETED_WITH_ERRORS
        : DailyBatchRunStatus.COMPLETED
      : DailyBatchRunStatus.RUNNING;

    await this.prisma.dailyBatchRun.update({
      where: { id: batchId },
      data: {
        ...counts,
        status,
        finishedAt: terminal ? new Date() : null,
        errorSummary: this.buildErrorSummary(items)
      }
    });
  }

  private mapConsultationStatus(status: ConsultationStatus) {
    if (status === ConsultationStatus.SUCCESS || status === ConsultationStatus.PARTIAL_SUCCESS) {
      return DailyBatchItemStatus.SUCCESS;
    }

    if (status === ConsultationStatus.TIMEOUT) {
      return DailyBatchItemStatus.TIMEOUT;
    }

    if (status === ConsultationStatus.BLOCKED || status === ConsultationStatus.FAILED) {
      return DailyBatchItemStatus.MANUAL_REVIEW_REQUIRED;
    }

    return DailyBatchItemStatus.PROCESSING;
  }

  private async markManualReview(itemId: string, code: string, error: unknown) {
    await this.prisma.dailyBatchItem.update({
      where: { id: itemId },
      data: {
        status: DailyBatchItemStatus.MANUAL_REVIEW_REQUIRED,
        errorCode: code,
        errorMessage: this.safeMessage(error instanceof Error ? error.message : String(error)),
        manualReviewRequired: true,
        finishedAt: new Date()
      }
    });
  }

  private buildErrorSummary(items: Array<{
    status: DailyBatchItemStatus;
    errorCode: string | null;
    errorMessage: string | null;
    provider: string;
    clientId: string;
    consultationId: string | null;
    updatedAt: Date;
  }>) {
    const errors = items
      .filter((item) => ERROR_ITEM_STATUSES.includes(item.status))
      .slice(-10)
      .map((item) => ({
        provider: item.provider,
        clientId: item.clientId,
        consultationId: item.consultationId,
        status: item.status,
        errorCode: item.errorCode,
        errorMessage: item.errorMessage,
        timestamp: item.updatedAt.toISOString()
      }));

    return errors.length ? errors : Prisma.JsonNull;
  }

  private toErrorSummary(code: string, error: unknown) {
    return [{
      errorCode: code,
      errorMessage: this.safeMessage(error instanceof Error ? error.message : String(error)),
      timestamp: new Date().toISOString()
    }];
  }

  private safeMessage(value: string) {
    return value.replace(/\d{5,}/g, "[masked]").slice(0, 500);
  }

  private maskIdentifier(value: string) {
    const digits = value.replace(/\D/g, "");
    if (digits.length <= 4) return "****";
    return `${digits.slice(0, 2)}***${digits.slice(-2)}`;
  }
}
