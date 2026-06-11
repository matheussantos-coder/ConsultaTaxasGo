import { Inject, Injectable } from "@nestjs/common";
import {
  PROVIDER_RUNTIME_TOKEN,
  ProviderExecutionContext,
  ProviderRuntimeBridge
} from "@fiscal/shared";

interface PersistAttemptInput {
  solverProvider: string;
  siteKey: string;
  requestId?: string | null;
  success: boolean;
  tokenReceived: boolean;
  latencyMs?: number | null;
  failureReason?: string | null;
  cost?: number | null;
  metadata?: Record<string, unknown>;
}

@Injectable()
export class CaptchaProviderMetricsService {
  constructor(
    @Inject(PROVIDER_RUNTIME_TOKEN)
    private readonly runtime: ProviderRuntimeBridge
  ) {}

  async persistAttempt(
    context: ProviderExecutionContext,
    input: PersistAttemptInput
  ) {
    return this.runtime.persistCaptchaSolverAttempt(context, {
      providerId: context.providerId,
      siteKey: input.siteKey,
      solverProvider: input.solverProvider,
      requestId: input.requestId ?? null,
      captchaType: "RECAPTCHA_V2",
      tokenReceived: input.tokenReceived,
      success: input.success,
      failureReason: input.failureReason ?? null,
      latencyMs: input.latencyMs ?? null,
      cost: input.cost ?? null,
      metadata: input.metadata
    });
  }

  async recordCounter(metricName: string, labels: Record<string, string>) {
    await this.runtime.recordMetric(`${metricName}:${JSON.stringify(labels)}`);
  }

  async recordLatency(labels: Record<string, string>, latencyMs: number) {
    await this.runtime.recordMetric(`captcha_provider_latency_ms:${JSON.stringify({ ...labels, latencyMs })}`);
  }
}
