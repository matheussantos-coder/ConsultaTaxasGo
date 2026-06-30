import { Injectable } from "@nestjs/common";
import {
  DEFAULT_GOIANIA_COOLDOWN_MS,
  DEFAULT_LOCK_LEASE_MS,
  DEFAULT_LOCK_RENEW_INTERVAL_MS,
  DEFAULT_PROVIDER_BACKOFF_MS,
  DEFAULT_PROVIDER_TIMEOUT_MS,
  DEFAULT_STALE_LOCK_TIMEOUT_MS,
  MAX_CONSULTATION_RETRIES,
  ProviderExecutionPolicy
} from "@fiscal/shared";

@Injectable()
export class ProviderPolicyService {
  private static readonly GOIANIA_MIN_AUTOMATIC_TIMEOUT_MS = 300_000;

  private readPositiveIntegerEnv(name: string): number | null {
    const raw = process.env[name];
    if (!raw) {
      return null;
    }

    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 0) {
      return null;
    }

    return parsed;
  }

  private buildDefaults(providerCode: string): ProviderExecutionPolicy {
    return {
      providerCode,
      retryLimit: MAX_CONSULTATION_RETRIES,
      retryBackoffMs: DEFAULT_PROVIDER_BACKOFF_MS,
      timeoutMs: DEFAULT_PROVIDER_TIMEOUT_MS,
      staleLockTimeoutMs: DEFAULT_STALE_LOCK_TIMEOUT_MS,
      staleAfterMs: DEFAULT_STALE_LOCK_TIMEOUT_MS,
      lockLeaseMs: DEFAULT_LOCK_LEASE_MS,
      lockRenewIntervalMs: DEFAULT_LOCK_RENEW_INTERVAL_MS,
      retryableErrors: ["TIMEOUT", "NETWORK", "PORTAL_UNAVAILABLE", "SESSION_EXPIRED"],
      nonRetryableErrors: ["UNKNOWN", "PARSER_FAILURE", "SELECTOR_BROKEN", "CAPTCHA_REQUIRED", "MUNICIPAL_BLOCK"]
    };
  }

  getPolicy(providerCode: string): ProviderExecutionPolicy {
    const defaults = this.buildDefaults(providerCode);

    if (providerCode === "goiania") {
      const manualCaptchaMode = (process.env.GOIANIA_CAPTCHA_MODE ?? "automatic").trim() === "manual_assisted";
      const manualCaptchaTimeoutMs = Number(process.env.MANUAL_CAPTCHA_TIMEOUT_MS ?? "180000");
      const automaticGoianiaExecutionTimeoutMs = Number(process.env.GOIANIA_PROVIDER_TIMEOUT_MS ?? "300000");
      const providerWindowAcquireTimeoutMs = Number(process.env.GOIANIA_PROVIDER_WINDOW_ACQUIRE_TIMEOUT_MS ?? "5000");
      const providerCooldownMs = Number(process.env.GOIANIA_PROVIDER_COOLDOWN_MS ?? String(DEFAULT_GOIANIA_COOLDOWN_MS));
      const configuredRetryLimit = this.readPositiveIntegerEnv("GOIANIA_PROVIDER_RETRY_LIMIT");
      const goianiaExecutionTimeoutMs =
        manualCaptchaMode && Number.isFinite(manualCaptchaTimeoutMs) && manualCaptchaTimeoutMs > 0
          ? manualCaptchaTimeoutMs + 120_000
          : Math.max(
              ProviderPolicyService.GOIANIA_MIN_AUTOMATIC_TIMEOUT_MS,
              Number.isFinite(automaticGoianiaExecutionTimeoutMs) && automaticGoianiaExecutionTimeoutMs > 0
                ? automaticGoianiaExecutionTimeoutMs
                : ProviderPolicyService.GOIANIA_MIN_AUTOMATIC_TIMEOUT_MS
            );
      const goianiaTimeoutMs =
        goianiaExecutionTimeoutMs +
        (Number.isFinite(providerWindowAcquireTimeoutMs) && providerWindowAcquireTimeoutMs > 0
          ? providerWindowAcquireTimeoutMs
          : 5_000) +
        (Number.isFinite(providerCooldownMs) && providerCooldownMs >= 0
          ? providerCooldownMs
          : DEFAULT_GOIANIA_COOLDOWN_MS);

      return {
        ...defaults,
        providerCode,
        retryLimit: configuredRetryLimit ?? 2,
        retryBackoffMs: 1000,
        timeoutMs: goianiaTimeoutMs,
        staleLockTimeoutMs: 60000,
        staleAfterMs: 60000,
        retryableErrors: [
          "TIMEOUT",
          "NETWORK",
          "PORTAL_UNAVAILABLE",
          "SESSION_EXPIRED",
          "RETRYABLE"
        ],
        nonRetryableErrors: [
          "CAPTCHA_REQUIRED",
          "SELECTOR_BROKEN",
          "PARSER_FAILURE",
          "MUNICIPAL_BLOCK"
        ],
        concurrencyLimit: 1,
        cooldownMs:
          Number.isFinite(providerCooldownMs) && providerCooldownMs >= 0
            ? providerCooldownMs
            : DEFAULT_GOIANIA_COOLDOWN_MS,
        jitterMs: 1000
      };
    }

    if (providerCode === "aparecida") {
      const configuredTimeoutMs = Number(process.env.APARECIDA_PROVIDER_TIMEOUT_MS ?? "240000");
      const configuredRetryLimit = this.readPositiveIntegerEnv("APARECIDA_PROVIDER_RETRY_LIMIT");
      return {
        ...defaults,
        providerCode,
        retryLimit: configuredRetryLimit ?? 2,
        retryBackoffMs: 3000,
        timeoutMs: Number.isFinite(configuredTimeoutMs) && configuredTimeoutMs > 0 ? configuredTimeoutMs : 240000,
        staleLockTimeoutMs: 120000,
        staleAfterMs: 120000,
        retryableErrors: [
          "PORTAL_TIMEOUT",
          "PORTAL_UNAVAILABLE",
          "NETWORK_ERROR",
          "SESSION_EXPIRED",
          "TOKEN_EXPIRED"
        ],
        nonRetryableErrors: [
          "taxpayer_not_found",
          "no_open_debts",
          "invalid_document",
          "blocked_by_municipality"
        ],
        jitterMs: 1000
      };
    }

    return defaults;
  }
}
