import { Injectable } from "@nestjs/common";

const SENSITIVE_KEYS = [
  "token",
  "authorization",
  "cookie",
  "session",
  "sessionid",
  "captcha",
  "twocaptcha",
  "nopecha",
  "apikey",
  "api-key",
  "asp",
  "sitekey",
  "recaptcha-response",
  "viewstate",
  "eventvalidation"
];

@Injectable()
export class PayloadMaskingService {
  mask<T>(input: T): T {
    return this.maskValue(input) as T;
  }

  private maskValue(value: unknown, key = ""): unknown {
    if (value === null || value === undefined) {
      return value;
    }

    if (Array.isArray(value)) {
      return value.map((item) => this.maskValue(item));
    }

    if (typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([entryKey, entryValue]) => [
          entryKey,
          this.maskValue(entryValue, entryKey)
        ])
      );
    }

    if (typeof value === "string" && this.isSensitiveKey(key)) {
      return this.maskString(value);
    }

    return value;
  }

  private isSensitiveKey(key: string) {
    const normalized = key.toLowerCase();
    return SENSITIVE_KEYS.some((sensitive) => normalized.includes(sensitive));
  }

  private maskString(value: string) {
    if (value.length <= 8) {
      return "********";
    }

    return `${value.slice(0, 3)}***${value.slice(-3)}`;
  }
}
