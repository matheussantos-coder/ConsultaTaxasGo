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
    const [recentConsultations, providers, heartbeats, queueCounts, dlqCounts, failures] = await Promise.all([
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
        dlq: dlqCounts
      },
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
