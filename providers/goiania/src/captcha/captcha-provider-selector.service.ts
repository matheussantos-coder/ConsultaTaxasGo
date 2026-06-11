import { Injectable } from "@nestjs/common";
import {
  CAPTCHA_PROVIDER_IDS,
  CaptchaProviderIdValue,
  CaptchaProviderSelectionRecord
} from "@fiscal/shared";

const VALID_PROVIDER_IDS = new Set<CaptchaProviderIdValue>([
  CAPTCHA_PROVIDER_IDS.TWOCAPTCHA,
  CAPTCHA_PROVIDER_IDS.NOPECHA,
  CAPTCHA_PROVIDER_IDS.NOPECHA_EXTENSION
]);

@Injectable()
export class CaptchaProviderSelectorService {
  resolveSelection(): CaptchaProviderSelectionRecord {
    const primary = this.readProvider("CAPTCHA_PROVIDER_PRIMARY", CAPTCHA_PROVIDER_IDS.TWOCAPTCHA);
    const fallback = this.readOptionalProvider(
      "CAPTCHA_PROVIDER_FALLBACK",
      CAPTCHA_PROVIDER_IDS.NOPECHA_EXTENSION
    );
    const failoverEnabled = this.readBoolean("CAPTCHA_PROVIDER_FAILOVER_ENABLED", true);
    const timeoutMs = this.readPositiveNumber(
      primary === CAPTCHA_PROVIDER_IDS.TWOCAPTCHA ? "TWOCAPTCHA_TIMEOUT_MS" : "CAPTCHA_PROVIDER_TIMEOUT_MS",
      primary === CAPTCHA_PROVIDER_IDS.TWOCAPTCHA ? 180_000 : 120_000
    );
    const maxRetries = this.readPositiveNumber(
      primary === CAPTCHA_PROVIDER_IDS.TWOCAPTCHA ? "TWOCAPTCHA_MAX_RETRIES" : "CAPTCHA_PROVIDER_MAX_RETRIES",
      2
    );

    return {
      primary,
      fallback: fallback === primary ? null : fallback,
      failoverEnabled,
      timeoutMs,
      maxRetries
    };
  }

  private readProvider(envKey: string, fallback: CaptchaProviderIdValue): CaptchaProviderIdValue {
    const value = (process.env[envKey] ?? fallback).trim() as CaptchaProviderIdValue;
    if (!VALID_PROVIDER_IDS.has(value)) {
      throw new Error(`${envKey} invalido: ${value}`);
    }
    return value;
  }

  private readOptionalProvider(envKey: string, fallback: CaptchaProviderIdValue): CaptchaProviderIdValue | null {
    const raw = (process.env[envKey] ?? fallback).trim();
    if (!raw) {
      return null;
    }
    if (!VALID_PROVIDER_IDS.has(raw as CaptchaProviderIdValue)) {
      throw new Error(`${envKey} invalido: ${raw}`);
    }
    return raw as CaptchaProviderIdValue;
  }

  private readBoolean(envKey: string, fallback: boolean) {
    const raw = process.env[envKey];
    if (!raw) {
      return fallback;
    }
    return raw.trim().toLowerCase() === "true";
  }

  private readPositiveNumber(envKey: string, fallback: number) {
    const parsed = Number(process.env[envKey] ?? `${fallback}`);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  }
}
