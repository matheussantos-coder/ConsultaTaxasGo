import { Injectable } from "@nestjs/common";
import {
  BlockedProviderError,
  CAPTCHA_PROVIDER_IDS,
  ProviderExecutionContext
} from "@fiscal/shared";
import { CaptchaProviderSelectorService } from "./captcha-provider-selector.service";
import { GoianiaCaptchaEventsService } from "./goiania-captcha-events.service";

export interface TwoCaptchaBootstrapConfig {
  provider: typeof CAPTCHA_PROVIDER_IDS.TWOCAPTCHA;
  apiKey: string;
  timeoutMs: number;
  pollingIntervalMs: number;
  maxRetries: number;
  apiKeySource: "TWOCAPTCHA_API_KEY" | "TWO_CAPTCHA_API_KEY";
}

@Injectable()
export class TwoCaptchaBootstrapService {
  constructor(
    private readonly selector: CaptchaProviderSelectorService,
    private readonly events: GoianiaCaptchaEventsService
  ) {}

  resolveConfig(): TwoCaptchaBootstrapConfig | null {
    const selection = this.selector.resolveSelection();
    if (selection.primary !== CAPTCHA_PROVIDER_IDS.TWOCAPTCHA) {
      return null;
    }

    const apiKeyEntry = this.readApiKey();
    const timeoutMs = this.readPositiveNumber(
      process.env.TWOCAPTCHA_TIMEOUT_MS ?? process.env.CAPTCHA_PROVIDER_TIMEOUT_MS,
      180_000,
      "TWOCAPTCHA_TIMEOUT_MS"
    );
    const pollingIntervalMs = this.readPositiveNumber(
      process.env.TWOCAPTCHA_POLLING_INTERVAL_MS,
      5_000,
      "TWOCAPTCHA_POLLING_INTERVAL_MS"
    );
    const maxRetries = this.readPositiveNumber(
      process.env.TWOCAPTCHA_MAX_RETRIES ?? process.env.CAPTCHA_PROVIDER_MAX_RETRIES,
      2,
      "TWOCAPTCHA_MAX_RETRIES"
    );

    if (!apiKeyEntry) {
      return {
        provider: CAPTCHA_PROVIDER_IDS.TWOCAPTCHA,
        apiKey: "",
        timeoutMs,
        pollingIntervalMs,
        maxRetries,
        apiKeySource: "TWOCAPTCHA_API_KEY"
      };
    }

    return {
      provider: CAPTCHA_PROVIDER_IDS.TWOCAPTCHA,
      apiKey: apiKeyEntry.value,
      timeoutMs,
      pollingIntervalMs,
      maxRetries,
      apiKeySource: apiKeyEntry.source
    };
  }

  async assertReady(context: ProviderExecutionContext) {
    const config = this.resolveConfig();
    if (!config) {
      return null;
    }

    if (!config.apiKey) {
      await this.events.twoCaptchaApiKeyMissing(context, {
        provider: config.provider,
        envKey: "TWOCAPTCHA_API_KEY",
        aliasAccepted: "TWO_CAPTCHA_API_KEY",
        timeoutMs: config.timeoutMs,
        pollingIntervalMs: config.pollingIntervalMs,
        maxRetries: config.maxRetries,
        code: "TWOCAPTCHA_API_KEY_MISSING"
      });
      throw new BlockedProviderError("TWOCAPTCHA_API_KEY_MISSING");
    }

    await this.events.twoCaptchaProviderReady(context, {
      provider: config.provider,
      apiKeyConfigured: true,
      apiKeySource: config.apiKeySource,
      timeoutMs: config.timeoutMs,
      pollingIntervalMs: config.pollingIntervalMs,
      maxRetries: config.maxRetries
    });

    return config;
  }

  private readApiKey() {
    const official = process.env.TWOCAPTCHA_API_KEY?.trim();
    if (official) {
      return {
        value: official,
        source: "TWOCAPTCHA_API_KEY" as const
      };
    }

    const alias = process.env.TWO_CAPTCHA_API_KEY?.trim();
    if (alias) {
      return {
        value: alias,
        source: "TWO_CAPTCHA_API_KEY" as const
      };
    }

    return null;
  }

  private readPositiveNumber(value: string | undefined, fallback: number, envKey: string) {
    const parsed = Number(value ?? `${fallback}`);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw new Error(`${envKey} invalido: ${value}`);
    }
    return parsed;
  }
}
