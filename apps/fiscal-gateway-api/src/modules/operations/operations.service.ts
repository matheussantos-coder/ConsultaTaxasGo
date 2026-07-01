import { Injectable } from "@nestjs/common";
import { ConsultationStatus, ExecutionEventLevel } from "@prisma/client";
import { WORKER_HEARTBEAT_STALE_MS } from "@fiscal/shared";
import { PrismaService } from "../prisma/prisma.service";
import { QueueService } from "../queue/queue.service";

@Injectable()
export class OperationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queueService: QueueService
  ) {}

  async getSummary(tenantId: string, workspaceId: string) {
    const [recentConsultations, providers, heartbeats, queueCounts, dlqCounts, dailyBatchQueueCounts, failures, dailyBatches] = await Promise.all([
      this.prisma.consultation.findMany({
        where: {
          tenantId,
          workspaceId
        },
        orderBy: {
          createdAt: "desc"
        },
        take: 10,
        include: {
          provider: true,
          _count: {
            select: {
              evidences: true,
              normalizedDebts: true
            }
          }
        }
      }),
      this.prisma.provider.findMany({
        orderBy: {
          code: "asc"
        },
        select: {
          id: true,
          code: true,
          name: true,
          status: true,
          updatedAt: true
        }
      }),
      this.prisma.workerHeartbeat.findMany({
        orderBy: {
          lastSeenAt: "desc"
        },
        take: 5
      }),
      this.queueService.getQueue().getJobCounts("waiting", "active", "delayed", "completed", "failed"),
      this.queueService.getDlq().getJobCounts("waiting", "active", "delayed", "completed", "failed"),
      this.queueService.getDailyBatchQueue().getJobCounts("waiting", "active", "delayed", "completed", "failed"),
      this.prisma.executionEvent.findMany({
        where: {
          tenantId,
          workspaceId,
          level: ExecutionEventLevel.ERROR
        },
        orderBy: {
          createdAt: "desc"
        },
        take: 10,
        include: {
          consultation: {
            include: {
              provider: true
            }
          }
        }
      }),
      this.prisma.dailyBatchRun.findMany({
        where: {
          tenantId,
          workspaceId
        },
        orderBy: {
          scheduledFor: "desc"
        },
        take: 5,
        include: {
          summaryEmails: {
            orderBy: { createdAt: "desc" },
            take: 1
          },
          items: {
            where: {
              manualReviewRequired: true
            },
            orderBy: {
              updatedAt: "desc"
            },
            take: 5,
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
      })
    ]);

    const staleThreshold = Date.now() - WORKER_HEARTBEAT_STALE_MS;

    const activeStatuses = new Set<ConsultationStatus>([
      ConsultationStatus.QUEUED,
      ConsultationStatus.PROCESSING,
      ConsultationStatus.RETRYING,
      ConsultationStatus.WAITING_FOR_MANUAL_CAPTCHA
    ]);

    return {
      generatedAt: new Date().toISOString(),
      consultations: {
        recent: recentConsultations.map((consultation) => ({
          id: consultation.id,
          status: consultation.status,
          providerCode: consultation.provider.code,
          municipalRegistration: this.maskIdentifier(consultation.municipalRegistration),
          queuedAt: consultation.queuedAt.toISOString(),
          updatedAt: consultation.updatedAt.toISOString(),
          debtsCount: consultation._count.normalizedDebts,
          evidencesCount: consultation._count.evidences,
          errorMessage: consultation.errorMessage
        })),
        activeCount: recentConsultations.filter((consultation) => activeStatuses.has(consultation.status)).length
      },
      providers: providers.map((provider) => ({
        ...provider,
        updatedAt: provider.updatedAt.toISOString()
      })),
      worker: {
        heartbeats: heartbeats.map((heartbeat) => ({
          workerId: heartbeat.workerId,
          service: heartbeat.service,
          lastSeenAt: heartbeat.lastSeenAt.toISOString(),
          stale: heartbeat.lastSeenAt.getTime() < staleThreshold,
          metadata: heartbeat.metadata
        })),
        lastHeartbeatAt: heartbeats[0]?.lastSeenAt.toISOString() ?? null,
        healthy: Boolean(heartbeats[0] && heartbeats[0].lastSeenAt.getTime() >= staleThreshold)
      },
      queues: {
        consultation: queueCounts,
        dlq: dlqCounts,
        dailyBatch: dailyBatchQueueCounts
      },
      dailyBatches: dailyBatches.map((batch) => ({
        id: batch.id,
        scheduledFor: batch.scheduledFor.toISOString(),
        startedAt: batch.startedAt?.toISOString() ?? null,
        finishedAt: batch.finishedAt?.toISOString() ?? null,
        status: batch.status,
        provider: batch.provider,
        city: batch.city,
        totalItems: batch.totalItems,
        successCount: batch.successCount,
        failedCount: batch.failedCount,
        timeoutCount: batch.timeoutCount,
        manualReviewCount: batch.manualReviewCount,
        skippedCount: batch.skippedCount,
        pendingCount: batch.pendingCount,
        errorSummary: batch.errorSummary,
        summaryEmail: batch.summaryEmails[0] ? {
          id: batch.summaryEmails[0].id,
          status: batch.summaryEmails[0].status,
          to: batch.summaryEmails[0].toEmails,
          cc: batch.summaryEmails[0].ccEmails,
          generatedAt: batch.summaryEmails[0].generatedAt.toISOString(),
          sentAt: batch.summaryEmails[0].sentAt?.toISOString() ?? null,
          errorCode: batch.summaryEmails[0].errorCode,
          errorMessage: batch.summaryEmails[0].errorMessage,
          automatic: batch.summaryEmails[0].automatic
        } : null,
        manualReviewItems: batch.items.map((item) => ({
          id: item.id,
          clientId: item.clientId,
          clientName: item.client.name,
          provider: item.provider,
          status: item.status,
          consultationId: item.consultationId,
          errorCode: item.errorCode,
          errorMessage: item.errorMessage,
          attempts: item.attempts,
          updatedAt: item.updatedAt.toISOString()
        }))
      })),
      failures: failures.map((failure) => ({
        id: failure.id,
        consultationId: failure.consultationId,
        providerCode: failure.consultation?.provider.code ?? null,
        type: failure.type,
        message: failure.message,
        createdAt: failure.createdAt.toISOString(),
        metadata: failure.metadata
      }))
    };
  }

  private maskIdentifier(value: string) {
    const digits = value.replace(/\D/g, "");
    if (digits.length <= 4) {
      return "****";
    }

    return `${digits.slice(0, 2)}***${digits.slice(-2)}`;
  }
}
