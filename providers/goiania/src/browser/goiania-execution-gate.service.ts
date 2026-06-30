import { Inject, Injectable } from "@nestjs/common";
import {
  CONSULTATION_STATUSES,
  DEFAULT_GOIANIA_COOLDOWN_MS,
  EXECUTION_EVENT_TYPES,
  ProviderExecutionContext,
  PROVIDER_RUNTIME_TOKEN,
  ProviderRuntimeBridge
} from "@fiscal/shared";

@Injectable()
export class GoianiaExecutionGateService {
  private static readonly scope = "provider:goiania:concurrency";

  constructor(
    @Inject(PROVIDER_RUNTIME_TOKEN)
    private readonly runtime: ProviderRuntimeBridge
  ) {}

  async enter(
    context: ProviderExecutionContext,
    input: {
      leaseMs: number;
      acquireTimeoutMs: number;
      pollIntervalMs?: number;
    }
  ) {
    const startedAt = Date.now();
    const deadline = startedAt + input.acquireTimeoutMs;
    const pollIntervalMs = input.pollIntervalMs ?? 250;
    let waitingMarked = false;

    while (Date.now() < deadline) {
      const token = await this.runtime.acquireScopedLock(GoianiaExecutionGateService.scope, input.leaseMs);
      if (token) {
        await this.runtime.updateConsultationStatus(context, {
          status: CONSULTATION_STATUSES.PROCESSING,
          metadata: {
            providerWindowStatus: "ACQUIRED",
            providerWindowScope: GoianiaExecutionGateService.scope,
            providerWindowWaitMs: Date.now() - startedAt,
            providerWindowAcquireTimeoutMs: input.acquireTimeoutMs
          }
        });
        await this.runtime.emitEvent(context, {
          type: EXECUTION_EVENT_TYPES.PROTOCOL_STEP_CAPTURED,
          level: "INFO",
          message: "Provider window acquired for Goiânia execution",
          metadata: {
            executionStage: "provider_window_acquired",
            providerWindowScope: GoianiaExecutionGateService.scope,
            providerWindowWaitMs: Date.now() - startedAt,
            providerWindowAcquireTimeoutMs: input.acquireTimeoutMs
          }
        });
        return { scope: GoianiaExecutionGateService.scope, token };
      }

      if (!waitingMarked) {
        waitingMarked = true;
        await this.runtime.updateConsultationStatus(context, {
          status: CONSULTATION_STATUSES.PROCESSING,
          metadata: {
            providerWindowStatus: "WAITING_PROVIDER_WINDOW",
            providerWindowScope: GoianiaExecutionGateService.scope,
            providerWindowWaitStartedAt: new Date(startedAt).toISOString(),
            providerWindowAcquireTimeoutMs: input.acquireTimeoutMs
          }
        });
        await this.runtime.emitEvent(context, {
          type: EXECUTION_EVENT_TYPES.PROTOCOL_STEP_CAPTURED,
          level: "WARN",
          message: "Waiting for Goiânia provider execution window",
          metadata: {
            executionStage: "provider_window_wait_started",
            providerWindowScope: GoianiaExecutionGateService.scope,
            providerWindowAcquireTimeoutMs: input.acquireTimeoutMs
          }
        });
      }

      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }

    await this.runtime.updateConsultationStatus(context, {
      status: CONSULTATION_STATUSES.PROCESSING,
      metadata: {
        providerWindowStatus: "WAIT_TIMEOUT",
        providerWindowScope: GoianiaExecutionGateService.scope,
        providerWindowWaitMs: Date.now() - startedAt,
        providerWindowAcquireTimeoutMs: input.acquireTimeoutMs
      }
    });
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.PROTOCOL_STEP_CAPTURED,
      level: "WARN",
      message: "Goiânia provider execution window wait timed out",
      metadata: {
        executionStage: "provider_window_wait_timeout",
        providerWindowScope: GoianiaExecutionGateService.scope,
        providerWindowWaitMs: Date.now() - startedAt,
        providerWindowAcquireTimeoutMs: input.acquireTimeoutMs
      }
    });
    return null;
  }

  async leave(
    context: ProviderExecutionContext,
    lock: { scope: string; token: string } | null,
    cooldownMs?: number
  ) {
    if (!lock) {
      return;
    }

    const waitMs = cooldownMs ?? DEFAULT_GOIANIA_COOLDOWN_MS;
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }

    await this.runtime.releaseScopedLock(lock.scope, lock.token);
    await this.runtime.updateConsultationStatus(context, {
      status: CONSULTATION_STATUSES.PROCESSING,
      metadata: {
        providerWindowStatus: "RELEASED",
        providerWindowScope: lock.scope,
        providerWindowCooldownMs: waitMs
      }
    });
  }
}
