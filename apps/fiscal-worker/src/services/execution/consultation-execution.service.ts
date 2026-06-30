import { createHash, randomUUID } from "crypto";
import { Injectable, Logger } from "@nestjs/common";
import {
  Consultation,
  ConsultationStatus,
  ExecutionEventLevel,
  ExecutionEventType,
  PayloadType,
  Prisma
} from "@prisma/client";
import {
  CONSULTATION_STATUSES,
  PROVIDER_ERROR_CATEGORIES,
  ProviderExecutionPayload
} from "@fiscal/shared";
import { DebtNormalizationService } from "../normalization/debt-normalization.service";
import { ExecutionEventsService } from "../execution-events.service";
import { PrismaService } from "../prisma.service";
import { ProvidersRegistry } from "../providers.registry";
import { RawPayloadPersistenceService } from "../persistence/raw-payload-persistence.service";
import { ConsultationQueueService } from "./consultation-queue.service";
import { ProviderPolicyService } from "../policies/provider-policy.service";
import { ProviderErrorClassifierService } from "../policies/provider-error-classifier.service";
import { DistributedLockService } from "../locking/distributed-lock.service";
import { ExecutionTimeoutManagerService } from "./execution-timeout-manager.service";
import { WorkerIdentityService } from "../worker-identity.service";
import { ProviderExecutionPolicy } from "@fiscal/shared";

@Injectable()
export class ConsultationExecutionService {
  private readonly logger = new Logger(ConsultationExecutionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly executionEvents: ExecutionEventsService,
    private readonly providersRegistry: ProvidersRegistry,
    private readonly rawPayloadPersistence: RawPayloadPersistenceService,
    private readonly debtNormalizationService: DebtNormalizationService,
    private readonly queueService: ConsultationQueueService,
    private readonly providerPolicyService: ProviderPolicyService,
    private readonly providerErrorClassifier: ProviderErrorClassifierService,
    private readonly distributedLockService: DistributedLockService,
    private readonly timeoutManager: ExecutionTimeoutManagerService,
    private readonly workerIdentity: WorkerIdentityService
  ) {}

  async execute(consultationId: string) {
    const executionStartedAt = Date.now();
    const consultation = await this.prisma.consultation.findUnique({
      where: { id: consultationId },
      include: {
        provider: true
      }
    });

    if (!consultation) {
      throw new Error(`Consultation ${consultationId} not found`);
    }

    const providerPolicy = this.providerPolicyService.getPolicy(consultation.provider.code);
    const lockKey = `consultation-lock:${consultation.id}`;
    const lockToken = randomUUID();
    const lockAcquired = await this.distributedLockService.acquire(
      lockKey,
      lockToken,
      providerPolicy.lockLeaseMs
    );

    if (!lockAcquired) {
      this.logger.warn(`Consultation ${consultationId} lock already held`);
      return;
    }

    const lockExpiresAt = new Date(Date.now() + providerPolicy.lockLeaseMs);
    const claimed = await this.prisma.consultation.updateMany({
      where: {
        id: consultationId,
        status: {
          in: [ConsultationStatus.QUEUED, ConsultationStatus.RETRYING]
        }
      },
      data: {
        status: ConsultationStatus.PROCESSING,
        startedAt: consultation.startedAt ?? new Date(),
        lockedAt: new Date(),
        lockToken,
        lockExpiresAt,
        assignedWorkerId: this.workerIdentity.workerId,
        lastHeartbeatAt: new Date(),
        timeoutAt: new Date(Date.now() + providerPolicy.timeoutMs),
        maxRetries: providerPolicy.retryLimit
      }
    });

    if (!claimed.count) {
      await this.distributedLockService.release(lockKey, lockToken);
      this.logger.warn(`Consultation ${consultationId} could not transition to processing`);
      return;
    }

    await this.executionEvents.create({
      consultationId: consultation.id,
      correlationId: consultation.correlationId,
      tenantId: consultation.tenantId,
      workspaceId: consultation.workspaceId,
      providerId: consultation.providerId,
      type: ExecutionEventType.LOCK_ACQUIRED,
      level: ExecutionEventLevel.INFO,
      message: "Distributed lock acquired",
      metadata: {
        workerId: this.workerIdentity.workerId,
        executionStage: "lock_acquired",
        retryCount: consultation.retryCount,
        attempt: consultation.retryCount,
        providerCode: consultation.provider.code
      }
    });

    await this.executionEvents.create({
      consultationId: consultation.id,
      correlationId: consultation.correlationId,
      tenantId: consultation.tenantId,
      workspaceId: consultation.workspaceId,
      providerId: consultation.providerId,
      type: ExecutionEventType.PROCESSING_STARTED,
      level: ExecutionEventLevel.INFO,
      message: "Consultation processing started",
      metadata: {
        workerId: this.workerIdentity.workerId,
        executionStage: "processing_started",
        retryCount: consultation.retryCount,
        attempt: consultation.retryCount,
        providerCode: consultation.provider.code
      }
    });

    const renewInterval = setInterval(() => {
      void this.renewLock(consultation.id, lockKey, lockToken, providerPolicy.lockLeaseMs);
    }, providerPolicy.lockRenewIntervalMs);

    try {
      const provider = this.providersRegistry.get(consultation.provider.code);

      await this.executionEvents.create({
        consultationId: consultation.id,
        correlationId: consultation.correlationId,
        tenantId: consultation.tenantId,
        workspaceId: consultation.workspaceId,
        providerId: consultation.providerId,
        type: ExecutionEventType.PROVIDER_EXECUTION_STARTED,
        level: ExecutionEventLevel.INFO,
        message: "Provider execution started",
      metadata: {
        workerId: this.workerIdentity.workerId,
        executionStage: "provider_execution_started",
        providerCode: consultation.provider.code,
        retryCount: consultation.retryCount,
        attempt: consultation.retryCount
      }
    });

      const result = await this.timeoutManager.runWithTimeout(
        provider.executeConsultation(this.toProviderExecutionPayload(consultation)),
        providerPolicy.timeoutMs
      );

      await this.rawPayloadPersistence.persist({
        consultationId: consultation.id,
        tenantId: consultation.tenantId,
        providerId: consultation.providerId,
        payloadType: PayloadType.RESPONSE,
        payloadJson: result.responsePayload
      });

      await this.executionEvents.create({
        consultationId: consultation.id,
        correlationId: consultation.correlationId,
        tenantId: consultation.tenantId,
        workspaceId: consultation.workspaceId,
        providerId: consultation.providerId,
        type: ExecutionEventType.PAYLOAD_PERSISTED,
        level: ExecutionEventLevel.INFO,
        message: "Response payload persisted",
      metadata: {
        workerId: this.workerIdentity.workerId,
        executionStage: "payload_persisted",
        payloadType: PayloadType.RESPONSE,
        retryCount: consultation.retryCount,
        attempt: consultation.retryCount,
        providerCode: consultation.provider.code
      }
    });

      const normalizedDebts = this.debtNormalizationService.normalize(result);
      const responseChecksum = this.createChecksum(result.responsePayload);

      await this.prisma.$transaction(async (tx) => {
        await tx.normalizedDebt.deleteMany({
          where: { consultationId: consultation.id }
        });

        if (normalizedDebts.length) {
          await tx.normalizedDebt.createMany({
            data: normalizedDebts.map((debt) => ({
              consultationId: consultation.id,
              debtType: debt.debtType,
              debtYear: debt.debtYear,
              debtReference: debt.debtReference,
              principalAmount: debt.principalAmount,
              penaltyAmount: debt.penaltyAmount,
              interestAmount: debt.interestAmount,
              totalAmount: debt.totalAmount,
              dueDate: this.parseNormalizedDebtDueDate(debt.dueDate),
              sourceChecksum: responseChecksum,
              metadata: debt.metadata as Prisma.InputJsonValue | undefined
            }))
          });
        }

        await tx.consultation.update({
          where: { id: consultation.id },
          data: {
            status: result.partial
              ? ConsultationStatus.PARTIAL_SUCCESS
              : ConsultationStatus.SUCCESS,
            completedAt: new Date(),
            failedAt: null,
            errorMessage: null,
            lockedAt: null,
            lockToken: null,
            lockExpiresAt: null,
            assignedWorkerId: null,
            lastHeartbeatAt: null,
            timeoutAt: null,
            metadata: {
              ...(consultation.metadata as Record<string, unknown> | null),
              ...(result.metadata ?? {})
            } as Prisma.InputJsonValue
          }
        });
      });

      await this.executionEvents.create({
        consultationId: consultation.id,
        correlationId: consultation.correlationId,
        tenantId: consultation.tenantId,
        workspaceId: consultation.workspaceId,
        providerId: consultation.providerId,
        type: ExecutionEventType.NORMALIZATION_COMPLETED,
        level: ExecutionEventLevel.INFO,
        message: "Debt normalization completed",
      metadata: {
        workerId: this.workerIdentity.workerId,
        executionStage: "normalization_completed",
        normalizedDebtsCount: normalizedDebts.length,
        retryCount: consultation.retryCount,
        attempt: consultation.retryCount,
        providerCode: consultation.provider.code,
        partial: Boolean(result.partial),
        debtCount: normalizedDebts.length
      }
    });

      await this.executionEvents.create({
        consultationId: consultation.id,
        correlationId: consultation.correlationId,
        tenantId: consultation.tenantId,
        workspaceId: consultation.workspaceId,
        providerId: consultation.providerId,
        type: ExecutionEventType.CONSULTATION_COMPLETED,
        level: ExecutionEventLevel.INFO,
        message: "Consultation completed",
        metadata: {
          workerId: this.workerIdentity.workerId,
          executionStage: "consultation_completed",
          status: result.partial ? CONSULTATION_STATUSES.PARTIAL_SUCCESS : CONSULTATION_STATUSES.SUCCESS,
          retryCount: consultation.retryCount,
          attempt: consultation.retryCount,
          providerCode: consultation.provider.code,
          partial: Boolean(result.partial),
          debtCount: normalizedDebts.length,
          durationMs: Date.now() - executionStartedAt
        }
      });
    } catch (error) {
      await this.handleFailure(consultation, error, providerPolicy, executionStartedAt);
    } finally {
      clearInterval(renewInterval);
      await this.releaseLock(consultation, consultation.provider.code, lockKey, lockToken);
    }
  }

  private async handleFailure(
    consultation: Consultation & { provider?: { code: string } },
    error: unknown,
    policy: ProviderExecutionPolicy,
    executionStartedAt: number
  ) {
    const classification = this.providerErrorClassifier.classify(error);

    if (this.isGoianiaProviderWindowBusy(consultation.provider?.code, classification.reason)) {
      await this.handleGoianiaProviderWindowBusy(consultation, executionStartedAt);
      return;
    }

    const nextRetryCount = consultation.retryCount + 1;
    const shouldRetry =
      this.isRetryAllowed(policy, classification.category, classification.reason, classification.retryable) &&
      nextRetryCount <= policy.retryLimit;

    if (classification.category === PROVIDER_ERROR_CATEGORIES.TIMEOUT) {
      await this.executionEvents.create({
        consultationId: consultation.id,
        correlationId: consultation.correlationId,
        tenantId: consultation.tenantId,
        workspaceId: consultation.workspaceId,
        providerId: consultation.providerId,
        type: ExecutionEventType.CONSULTATION_TIMEOUT,
        level: ExecutionEventLevel.ERROR,
        message: "Consultation execution timed out",
        metadata: {
          workerId: this.workerIdentity.workerId,
          executionStage: "timeout",
          retryCount: nextRetryCount,
          attempt: nextRetryCount,
          providerCode: consultation.provider?.code ?? "unknown",
          durationMs: Date.now() - executionStartedAt
        }
      });
    }

    if (shouldRetry) {
      const retryDelay =
        policy.retryBackoffMs * Math.max(nextRetryCount, 1) +
        Math.min(policy.jitterMs ?? 0, 1000);

      await this.prisma.consultation.update({
        where: { id: consultation.id },
        data: {
          retryCount: nextRetryCount,
          status: ConsultationStatus.RETRYING,
          failedAt: null,
          errorMessage: classification.reason,
          lockedAt: null,
          lockToken: null,
          lockExpiresAt: null,
          assignedWorkerId: null,
          lastHeartbeatAt: null,
          timeoutAt: null,
          maxRetries: policy.retryLimit
        }
      });

      await this.executionEvents.create({
        consultationId: consultation.id,
        correlationId: consultation.correlationId,
        tenantId: consultation.tenantId,
        workspaceId: consultation.workspaceId,
        providerId: consultation.providerId,
        type: ExecutionEventType.RETRY_STARTED,
        level: ExecutionEventLevel.WARN,
        message: "Retry execution started",
        metadata: {
          workerId: this.workerIdentity.workerId,
          executionStage: "retry_started",
          retryCount: nextRetryCount,
          attempt: nextRetryCount,
          providerCode: consultation.provider?.code ?? "unknown",
          category: classification.category
        }
      });

      await this.executionEvents.create({
        consultationId: consultation.id,
        correlationId: consultation.correlationId,
        tenantId: consultation.tenantId,
        workspaceId: consultation.workspaceId,
        providerId: consultation.providerId,
        type: ExecutionEventType.RETRY_SCHEDULED,
        level: ExecutionEventLevel.WARN,
        message: "Retry scheduled for consultation",
        metadata: {
          workerId: this.workerIdentity.workerId,
          executionStage: "retry_scheduled",
          retryCount: nextRetryCount,
          maxRetries: policy.retryLimit,
          retryDelayMs: retryDelay,
          attempt: nextRetryCount,
          providerCode: consultation.provider?.code ?? "unknown",
          category: classification.category
        }
      });

      await this.queueService.enqueueConsultation({
        consultationId: consultation.id,
        tenantId: consultation.tenantId,
        workspaceId: consultation.workspaceId,
        providerId: consultation.providerId,
        providerCode: consultation.provider?.code ?? "unknown",
        correlationId: consultation.correlationId,
        municipalRegistration: consultation.municipalRegistration,
        attempt: nextRetryCount
      }, retryDelay);

      return;
    }

    const finalStatus = this.mapTerminalStatus(classification.category);

    await this.prisma.consultation.update({
      where: { id: consultation.id },
      data: {
        retryCount: nextRetryCount,
        status: finalStatus,
        failedAt: new Date(),
        errorMessage: classification.reason,
        dlqMovedAt: new Date(),
        dlqReason: classification.reason,
        lockedAt: null,
        lockToken: null,
        lockExpiresAt: null,
        assignedWorkerId: null,
        lastHeartbeatAt: null,
        timeoutAt: null,
        maxRetries: policy.retryLimit
      }
    });

    await this.executionEvents.create({
      consultationId: consultation.id,
      correlationId: consultation.correlationId,
      tenantId: consultation.tenantId,
      workspaceId: consultation.workspaceId,
      providerId: consultation.providerId,
      type: ExecutionEventType.CONSULTATION_FAILED,
      level: ExecutionEventLevel.ERROR,
      message: "Consultation failed",
      metadata: {
        workerId: this.workerIdentity.workerId,
        executionStage: "consultation_failed",
        retryCount: nextRetryCount,
        finalStatus,
        category: classification.category,
        error: classification.reason,
        attempt: nextRetryCount,
        providerCode: consultation.provider?.code ?? "unknown",
        durationMs: Date.now() - executionStartedAt
      }
    });

    await this.queueService.moveToDlq({
      consultationId: consultation.id,
      correlationId: consultation.correlationId,
      providerCode: consultation.provider?.code ?? "unknown",
      municipalRegistration: consultation.municipalRegistration,
      reason: classification.reason,
      retryCount: nextRetryCount,
      metadata: {
        category: classification.category,
        status: finalStatus
      }
    });

    await this.executionEvents.create({
      consultationId: consultation.id,
      correlationId: consultation.correlationId,
      tenantId: consultation.tenantId,
      workspaceId: consultation.workspaceId,
      providerId: consultation.providerId,
      type: ExecutionEventType.DLQ_MOVED,
      level: ExecutionEventLevel.ERROR,
      message: "Consultation moved to dead letter queue",
      metadata: {
        workerId: this.workerIdentity.workerId,
        executionStage: "dlq_moved",
        retryCount: nextRetryCount,
        reason: classification.reason,
        category: classification.category,
        attempt: nextRetryCount,
        providerCode: consultation.provider?.code ?? "unknown"
      }
    });
  }

  private async handleGoianiaProviderWindowBusy(
    consultation: Consultation & { provider?: { code: string } },
    executionStartedAt: number
  ) {
    const currentMetadata = (consultation.metadata as Record<string, unknown> | null) ?? {};
    const previousRequeues = this.readCount(currentMetadata.windowBusyRequeues);
    const nextWindowBusyRequeues = previousRequeues + 1;
    const retryDelay = this.resolveGoianiaWindowBusyDelay(nextWindowBusyRequeues);

    await this.prisma.consultation.update({
      where: { id: consultation.id },
      data: {
        status: ConsultationStatus.QUEUED,
        failedAt: null,
        errorMessage: null,
        lockedAt: null,
        lockToken: null,
        lockExpiresAt: null,
        assignedWorkerId: null,
        lastHeartbeatAt: null,
        timeoutAt: null,
        metadata: {
          ...currentMetadata,
          providerWindowStatus: "REQUEUED_BUSY",
          providerWindowScope: "provider:goiania:concurrency",
          providerWindowPending: true,
          providerWindowBusyAt: new Date().toISOString(),
          providerWindowBusyReason: "GOIANIA_PROVIDER_WINDOW_BUSY",
          windowBusyRequeues: nextWindowBusyRequeues,
          requeued: true,
          lastOperationalRequeueAt: new Date().toISOString(),
          lastOperationalRequeueDelayMs: retryDelay
        } as Prisma.InputJsonValue
      }
    });

    await this.executionEvents.create({
      consultationId: consultation.id,
      correlationId: consultation.correlationId,
      tenantId: consultation.tenantId,
      workspaceId: consultation.workspaceId,
      providerId: consultation.providerId,
      type: ExecutionEventType.RETRY_SCHEDULED,
      level: ExecutionEventLevel.WARN,
      message: "GOIANIA_PROVIDER_WINDOW_BUSY_REQUEUED",
      metadata: {
        workerId: this.workerIdentity.workerId,
        executionStage: "goiania_provider_window_busy_requeued",
        providerCode: consultation.provider?.code ?? "unknown",
        retryCount: consultation.retryCount,
        attempt: consultation.retryCount,
        category: "GOIANIA_PROVIDER_WINDOW_BUSY",
        operationalRequeue: true,
        windowBusyRequeues: nextWindowBusyRequeues,
        retryDelayMs: retryDelay,
        durationMs: Date.now() - executionStartedAt
      }
    });

    await this.queueService.enqueueConsultation({
      consultationId: consultation.id,
      tenantId: consultation.tenantId,
      workspaceId: consultation.workspaceId,
      providerId: consultation.providerId,
      providerCode: consultation.provider?.code ?? "unknown",
      correlationId: consultation.correlationId,
      municipalRegistration: consultation.municipalRegistration,
      attempt: consultation.retryCount
    }, retryDelay, {
      deduplicationSuffix: `window_busy_${nextWindowBusyRequeues}`
    });
  }

  private isRetryAllowed(
    policy: ProviderExecutionPolicy,
    category: string,
    reason: string,
    classifierRetryable: boolean
  ) {
    const reasonKey = String(reason || "").trim();
    const categoryAliases = this.buildRetryAliases(category);

    if ((policy.nonRetryableErrors ?? []).some((entry: string) => this.matchesRetryEntry(entry, categoryAliases, reasonKey))) {
      return false;
    }

    if ((policy.retryableErrors ?? []).length) {
      return policy.retryableErrors!.some((entry: string) => this.matchesRetryEntry(entry, categoryAliases, reasonKey));
    }

    return classifierRetryable;
  }

  private isGoianiaProviderWindowBusy(providerCode: string | undefined, reason: string) {
    return providerCode === "goiania" && String(reason ?? "").trim() === "GOIANIA_PROVIDER_WINDOW_BUSY";
  }

  private buildRetryAliases(category: string) {
    const aliases = new Set([String(category || "").trim()]);

    if (category === PROVIDER_ERROR_CATEGORIES.TIMEOUT) {
      aliases.add("PORTAL_TIMEOUT");
      aliases.add("TIMEOUT");
    }

    if (category === PROVIDER_ERROR_CATEGORIES.NETWORK) {
      aliases.add("NETWORK_ERROR");
    }

    if (category === PROVIDER_ERROR_CATEGORIES.PORTAL_UNAVAILABLE) {
      aliases.add("PORTAL_UNAVAILABLE");
    }

    if (category === PROVIDER_ERROR_CATEGORIES.SESSION_EXPIRED) {
      aliases.add("SESSION_EXPIRED");
      aliases.add("TOKEN_EXPIRED");
    }

    return [...aliases].filter(Boolean);
  }

  private matchesRetryEntry(entry: string, aliases: string[], reason: string) {
    const normalizedEntry = String(entry || "").trim().toLowerCase();
    if (!normalizedEntry) {
      return false;
    }

    if (aliases.some((alias) => alias.toLowerCase() === normalizedEntry)) {
      return true;
    }

    return reason.toLowerCase() === normalizedEntry;
  }

  private mapTerminalStatus(category: string) {
    if (
      category === PROVIDER_ERROR_CATEGORIES.BLOCKING ||
      category === PROVIDER_ERROR_CATEGORIES.CAPTCHA_REQUIRED ||
      category === PROVIDER_ERROR_CATEGORIES.MUNICIPAL_BLOCK
    ) {
      return ConsultationStatus.BLOCKED;
    }

    if (category === PROVIDER_ERROR_CATEGORIES.TIMEOUT) {
      return ConsultationStatus.TIMEOUT;
    }

    return ConsultationStatus.FAILED;
  }

  private parseNormalizedDebtDueDate(value?: string) {
    if (!value) {
      return undefined;
    }

    const isoCandidate = new Date(value);
    if (!Number.isNaN(isoCandidate.getTime())) {
      return isoCandidate;
    }

    const brMatch = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value.trim());
    if (!brMatch) {
      return undefined;
    }

    const [, day, month, year] = brMatch;
    const normalized = new Date(Number(year), Number(month) - 1, Number(day), 12, 0, 0, 0);
    return Number.isNaN(normalized.getTime()) ? undefined : normalized;
  }

  private async renewLock(
    consultationId: string,
    lockKey: string,
    lockToken: string,
    leaseMs: number
  ) {
    const renewed = await this.distributedLockService.renew(lockKey, lockToken, leaseMs);

    if (!renewed) {
      this.logger.warn(`Failed to renew lock for consultation ${consultationId}`);
      return;
    }

    await this.prisma.consultation.update({
      where: {
        id: consultationId
      },
      data: {
        lockExpiresAt: new Date(Date.now() + leaseMs),
        lastHeartbeatAt: new Date()
      }
    });
  }

  private async releaseLock(
    consultation: Consultation,
    providerCode: string,
    lockKey: string,
    lockToken: string
  ) {
    await this.distributedLockService.release(lockKey, lockToken);

    await this.executionEvents.create({
      consultationId: consultation.id,
      correlationId: consultation.correlationId,
      tenantId: consultation.tenantId,
      workspaceId: consultation.workspaceId,
      providerId: consultation.providerId,
      type: ExecutionEventType.LOCK_RELEASED,
      level: ExecutionEventLevel.INFO,
      message: "Distributed lock released",
      metadata: {
        workerId: this.workerIdentity.workerId,
        executionStage: "lock_released",
        retryCount: consultation.retryCount,
        attempt: consultation.retryCount,
        providerCode
      }
    });
  }

  private toProviderExecutionPayload(
    consultation: Consultation & { provider: { code: string } }
  ): ProviderExecutionPayload {
    return {
      consultationId: consultation.id,
      tenantId: consultation.tenantId,
      workspaceId: consultation.workspaceId,
      providerId: consultation.providerId,
      providerCode: consultation.provider.code,
      municipalRegistration: consultation.municipalRegistration,
      correlationId: consultation.correlationId,
      retryCount: consultation.retryCount,
      metadata: (consultation.metadata as Record<string, unknown> | undefined) ?? undefined,
      runtime: {
        emitOperationalEvent: async (input: {
          name: string;
          level?: "INFO" | "WARN" | "ERROR";
          message: string;
          durationMs?: number;
          partial?: boolean;
          debtCount?: number;
          metadata?: Record<string, unknown>;
        }) => {
          await this.executionEvents.create({
            consultationId: consultation.id,
            correlationId: consultation.correlationId,
            tenantId: consultation.tenantId,
            workspaceId: consultation.workspaceId,
            providerId: consultation.providerId,
            type: ExecutionEventType.PROTOCOL_STEP_CAPTURED,
            level: this.toExecutionEventLevel(input.level),
            message: input.message,
            metadata: {
              workerId: this.workerIdentity.workerId,
              providerCode: consultation.provider.code,
              retryCount: consultation.retryCount,
              attempt: consultation.retryCount,
              executionStage: "provider_operational_event",
              operationalEvent: input.name,
              durationMs: input.durationMs,
              partial: input.partial,
              debtCount: input.debtCount,
              ...(input.metadata ?? {})
            }
          });
        }
      }
    };
  }

  private toExecutionEventLevel(level?: "INFO" | "WARN" | "ERROR") {
    if (level === "WARN") {
      return ExecutionEventLevel.WARN;
    }

    if (level === "ERROR") {
      return ExecutionEventLevel.ERROR;
    }

    return ExecutionEventLevel.INFO;
  }

  private resolveGoianiaWindowBusyDelay(windowBusyRequeues: number) {
    if (windowBusyRequeues <= 1) {
      return 30_000;
    }
    if (windowBusyRequeues === 2) {
      return 60_000;
    }
    return 120_000;
  }

  private readCount(value: unknown) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0;
  }

  private createChecksum(payload: Record<string, unknown>) {
    return createHash("sha256")
      .update(JSON.stringify(payload))
      .digest("hex");
  }
}
