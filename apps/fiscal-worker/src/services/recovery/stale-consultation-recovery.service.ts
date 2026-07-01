import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { ConsultationStatus, ExecutionEventLevel, ExecutionEventType } from "@prisma/client";
import { WORKER_HEARTBEAT_STALE_MS } from "@fiscal/shared";
import { PrismaService } from "../prisma.service";
import { ConsultationQueueService } from "../execution/consultation-queue.service";
import { ExecutionEventsService } from "../execution-events.service";
import { ProviderPolicyService } from "../policies/provider-policy.service";

@Injectable()
export class StaleConsultationRecoveryService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(StaleConsultationRecoveryService.name);
  private interval: NodeJS.Timeout | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly queueService: ConsultationQueueService,
    private readonly executionEvents: ExecutionEventsService,
    private readonly providerPolicyService: ProviderPolicyService
  ) {}

  onModuleInit() {
    this.interval = setInterval(() => {
      void this.recover().catch((error) => {
        this.logger.error("Stale consultation recovery failed", error instanceof Error ? error.stack : String(error));
      });
    }, 15000);
  }

  async recover() {
    const now = Date.now();
    const staleConsultations = await this.prisma.consultation.findMany({
      where: {
        status: ConsultationStatus.PROCESSING
      },
      include: {
        provider: true
      },
      take: 20
    });

    for (const consultation of staleConsultations) {
      const staleAfterMs =
        this.providerPolicyService.getPolicy(consultation.provider.code).staleAfterMs
        ?? WORKER_HEARTBEAT_STALE_MS;
      const staleThreshold = new Date(now - staleAfterMs);
      const lockExpired = Boolean(consultation.lockExpiresAt && consultation.lockExpiresAt < new Date(now));
      const heartbeatExpired = Boolean(
        consultation.lastHeartbeatAt && consultation.lastHeartbeatAt < staleThreshold
      );

      if (!lockExpired && !heartbeatExpired) {
        continue;
      }

      const heartbeat = consultation.assignedWorkerId
        ? await this.prisma.workerHeartbeat.findUnique({
            where: {
              workerId: consultation.assignedWorkerId
            }
          })
        : null;

      if (heartbeat && heartbeat.lastSeenAt >= staleThreshold) {
        continue;
      }

      this.logger.warn(`Recovering stale consultation ${consultation.id}`);

      await this.prisma.consultation.update({
        where: {
          id: consultation.id
        },
        data: {
          status: ConsultationStatus.RETRYING,
          lockedAt: null,
          lockToken: null,
          lockExpiresAt: null,
          assignedWorkerId: null,
          lastHeartbeatAt: null,
          timeoutAt: null,
          errorMessage: "Recovered stale execution"
        }
      });

      await this.executionEvents.create({
        consultationId: consultation.id,
        correlationId: consultation.correlationId,
        tenantId: consultation.tenantId,
        workspaceId: consultation.workspaceId,
        providerId: consultation.providerId,
        type: ExecutionEventType.STALE_RECOVERED,
        level: ExecutionEventLevel.WARN,
        message: "Stale consultation recovered and re-enqueued",
        metadata: {
          workerId: consultation.assignedWorkerId,
          executionStage: "stale_recovery",
          providerCode: consultation.provider.code,
          staleAfterMs,
          lockExpired,
          heartbeatExpired
        }
      });

      await this.queueService.enqueueConsultation({
        consultationId: consultation.id,
        tenantId: consultation.tenantId,
        workspaceId: consultation.workspaceId,
        providerId: consultation.providerId,
        providerCode: consultation.provider.code,
        correlationId: consultation.correlationId,
        municipalRegistration: consultation.municipalRegistration,
        attempt: consultation.retryCount
      });
    }
  }

  onModuleDestroy() {
    if (this.interval) {
      clearInterval(this.interval);
    }
  }
}
