import { Injectable } from "@nestjs/common";
import {
  CaptchaProviderIdValue,
  ProviderExecutionContext,
  RetryableProviderError
} from "@fiscal/shared";
import {
  CaptchaProviderError,
  CaptchaProviderSolveResult,
  CaptchaSolveRecaptchaInput,
  isCaptchaProviderError
} from "./captcha-provider.interface";
import { GoianiaCaptchaEventsService } from "./goiania-captcha-events.service";
import { CaptchaProviderMetricsService } from "./captcha-provider-metrics.service";
import { CaptchaProviderRegistryService } from "./captcha-provider-registry.service";
import { CaptchaProviderSelectorService } from "./captcha-provider-selector.service";

@Injectable()
export class CaptchaOrchestratorService {
  constructor(
    private readonly selector: CaptchaProviderSelectorService,
    private readonly registry: CaptchaProviderRegistryService,
    private readonly events: GoianiaCaptchaEventsService,
    private readonly metrics: CaptchaProviderMetricsService
  ) {}

  async solveRecaptcha(
    context: ProviderExecutionContext,
    input: CaptchaSolveRecaptchaInput
  ): Promise<CaptchaProviderSolveResult> {
    const selection = this.selector.resolveSelection();
    const providerOrder = this.buildProviderOrder(selection.primary, selection.fallback, selection.failoverEnabled);
    let lastFailure: CaptchaProviderError | Error | null = null;
    let previousProvider: CaptchaProviderIdValue | null = null;

    await this.events.solverStarted(context, {
      mode: "automatic",
      ...selection,
      providerOrder
    });

    for (const providerId of providerOrder) {
      const provider = this.registry.get(providerId);
      if (!provider.isConfigured()) {
        lastFailure = new CaptchaProviderError(`Captcha provider ${providerId} nao configurado`, {
          provider: providerId,
          category: "PROVIDER_UNAVAILABLE",
          retryable: true,
          solveStatus: "FAILED"
        });
      } else {
        if (previousProvider) {
          await this.events.providerSwitched(context, {
            provider: providerId,
            previousProvider
          });
        }

        await this.events.providerSelected(context, {
          provider: providerId,
          timeoutMs: selection.timeoutMs,
          maxRetries: selection.maxRetries,
          fallbackEnabled: selection.failoverEnabled
        });

        await this.metrics.recordCounter("captcha_provider_total", {
          provider: providerId,
          municipality: context.providerCode,
          status: "started"
        });

        for (let attempt = 1; attempt <= selection.maxRetries; attempt += 1) {
          try {
            await this.events.tokenRequested(context, {
              solverProvider: providerId,
              attempt,
              pageUrl: input.pageUrl,
              siteKey: input.siteKey
            });

            const result = await provider.solveRecaptcha(context, input, {
              timeoutMs: selection.timeoutMs,
              maxRetries: selection.maxRetries
            });

            await this.metrics.persistAttempt(context, {
              solverProvider: providerId,
              siteKey: input.siteKey,
              requestId: result.requestId,
              success: true,
              tokenReceived: true,
              latencyMs: result.latencyMs,
              metadata: {
                attempt,
                provider: providerId,
                pageUrl: input.pageUrl,
                pollingCount: result.pollingCount,
                solveStatus: result.solveStatus,
                retriesUsed: result.retriesUsed,
                ...(result.metadata ?? {})
              }
            });

            await this.events.tokenReceived(context, {
              solverProvider: providerId,
              attempt,
              requestId: result.requestId,
              latencyMs: result.latencyMs,
              pollingCount: result.pollingCount
            });

            await this.events.providerValidationSuccess(context, {
              provider: providerId,
              latencyMs: result.latencyMs,
              retryCount: attempt - 1
            });

            await this.metrics.recordCounter("captcha_provider_success_total", {
              provider: providerId,
              municipality: context.providerCode,
              status: "success"
            });
            await this.metrics.recordLatency({
              provider: providerId,
              municipality: context.providerCode,
              status: "success"
            }, result.latencyMs);

            return {
              ...result,
              retriesUsed: attempt
            };
          } catch (error) {
            const failure = this.normalizeFailure(error, providerId);
            lastFailure = failure;

            await this.metrics.persistAttempt(context, {
              solverProvider: providerId,
              siteKey: input.siteKey,
              requestId: failure.requestId,
              success: false,
              tokenReceived: false,
              latencyMs: failure.latencyMs,
              failureReason: failure.category,
              metadata: {
                attempt,
                provider: providerId,
                pageUrl: input.pageUrl,
                pollingCount: failure.pollingCount,
                solveStatus: failure.solveStatus,
                failureCategory: failure.category,
                ...(failure.metadata ?? {})
              }
            });

            await this.events.providerFailed(context, {
              provider: providerId,
              latencyMs: failure.latencyMs,
              retryCount: attempt - 1,
              failureCategory: failure.category
            });

            if (failure.solveStatus === "TIMEOUT") {
              await this.events.solverTimeout(context, {
                solverProvider: providerId,
                attempt,
                latencyMs: failure.latencyMs
              });
              await this.metrics.recordCounter("captcha_provider_timeout_total", {
                provider: providerId,
                municipality: context.providerCode,
                status: "timeout"
              });
            } else {
              await this.events.solverFailed(context, {
                solverProvider: providerId,
                attempt,
                latencyMs: failure.latencyMs,
                failureReason: failure.category
              });
            }

            await this.metrics.recordCounter("captcha_provider_failure_total", {
              provider: providerId,
              municipality: context.providerCode,
              status: failure.category
            });

            if (!failure.retryable || attempt >= selection.maxRetries) {
              break;
            }
          }
        }
      }

      const shouldFailover =
        selection.failoverEnabled &&
        providerId === selection.primary &&
        selection.fallback &&
        this.isRetryableFailure(lastFailure);

      if (shouldFailover) {
        const fallbackProvider = selection.fallback as CaptchaProviderIdValue;
        await this.events.providerFallback(context, {
          provider: fallbackProvider,
          previousProvider: providerId,
          failureCategory: this.extractFailureCategory(lastFailure)
        });
        await this.metrics.recordCounter("captcha_provider_fallback_total", {
          provider: fallbackProvider,
          municipality: context.providerCode,
          status: "fallback"
        });
      } else if (lastFailure) {
        break;
      }

      previousProvider = providerId;
    }

    throw new RetryableProviderError(
      `Falha ao obter token reCAPTCHA automaticamente: ${lastFailure instanceof Error ? lastFailure.message : "unknown"}`
    );
  }

  private buildProviderOrder(
    primary: CaptchaProviderIdValue,
    fallback: CaptchaProviderIdValue | null,
    failoverEnabled: boolean
  ) {
    if (!failoverEnabled || !fallback || fallback === primary) {
      return [primary];
    }
    return [primary, fallback];
  }

  private normalizeFailure(error: unknown, providerId: CaptchaProviderIdValue) {
    if (isCaptchaProviderError(error)) {
      return error;
    }

    return new CaptchaProviderError(error instanceof Error ? error.message : "Unknown captcha provider failure", {
      provider: providerId,
      category: "UNKNOWN",
      retryable: true,
      solveStatus: "FAILED"
    });
  }

  private isRetryableFailure(error: CaptchaProviderError | Error | null) {
    return isCaptchaProviderError(error) ? error.retryable : Boolean(error);
  }

  private extractFailureCategory(error: CaptchaProviderError | Error | null) {
    return isCaptchaProviderError(error) ? error.category : "UNKNOWN";
  }
}
