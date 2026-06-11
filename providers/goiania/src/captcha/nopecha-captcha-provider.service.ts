import { performance } from "perf_hooks";
import { Injectable } from "@nestjs/common";
import { CAPTCHA_PROVIDER_IDS, ProviderExecutionContext } from "@fiscal/shared";
import {
  CaptchaProvider,
  CaptchaProviderError,
  CaptchaProviderExecutionOptions,
  CaptchaProviderSolveResult,
  CaptchaSolveRecaptchaInput
} from "./captcha-provider.interface";

interface NopechaClient {
  post(endpoint: string, data: Record<string, unknown>): Promise<{ data?: string; error?: unknown; message?: string }>;
  get(
    endpoint: string,
    data: Record<string, string>,
    retries: number,
    interval: number
  ): Promise<{ data?: string; error?: unknown; message?: string }>;
}

type NopechaModule = {
  Configuration: new (input: { apiKey: string; apiBase?: string }) => { apiKey: string; apiBase?: string };
  NopeCHAApi: new (configuration: { apiKey: string; apiBase?: string }) => NopechaClient;
};

@Injectable()
export class NopechaCaptchaProviderService implements CaptchaProvider {
  readonly id = CAPTCHA_PROVIDER_IDS.NOPECHA;
  private readonly nopechaModule: NopechaModule;

  constructor() {
    this.nopechaModule = require("nopecha") as NopechaModule;
  }

  isConfigured() {
    return Boolean(process.env.NOPECHA_API_KEY?.trim());
  }

  async solveRecaptcha(
    _context: ProviderExecutionContext,
    input: CaptchaSolveRecaptchaInput,
    options: CaptchaProviderExecutionOptions
  ): Promise<CaptchaProviderSolveResult> {
    const apiKey = process.env.NOPECHA_API_KEY?.trim();
    if (!apiKey) {
      throw new CaptchaProviderError("NOPECHA_API_KEY nao configurada", {
        provider: this.id,
        category: "PROVIDER_UNAVAILABLE",
        retryable: true,
        solveStatus: "FAILED"
      });
    }

    const configuration = new this.nopechaModule.Configuration({
      apiKey
    });
    const client = new this.nopechaModule.NopeCHAApi(configuration);
    const startedAt = performance.now();

    try {
      const requestPayload: Record<string, unknown> = {
        type: "recaptcha2",
        sitekey: input.siteKey,
        url: input.pageUrl,
        useragent: input.userAgent
      };

      if (input.enterprise || input.dataS) {
        requestPayload.data = {
          enterprise: input.enterprise ?? false,
          ...(input.dataS ? { s: input.dataS } : {})
        };
      }

      const submitResponse = await client.post("/token", requestPayload);
      const requestId = String(submitResponse.data ?? "");

      if (!requestId) {
        throw new CaptchaProviderError("NopeCHA nao retornou requestId", {
          provider: this.id,
          category: "INVALID_RESPONSE",
          retryable: true,
          solveStatus: "FAILED"
        });
      }

      const pollingIntervalSeconds = 1;
      const maxPolls = Math.max(1, Math.ceil(options.timeoutMs / 1000));
      let pollingCount = 0;

      while (pollingCount < maxPolls) {
        pollingCount += 1;
        const response = await client.get("/token", { id: requestId }, 1, pollingIntervalSeconds);
        const token = typeof response?.data === "string" ? response.data.trim() : "";

        if (token) {
          const latencyMs = Math.round(performance.now() - startedAt);
          return {
            provider: this.id,
            requestId,
            token,
            latencyMs,
            pollingCount,
            retriesUsed: 1,
            solveStatus: "TOKEN_RECEIVED",
            metadata: {
              requestPayload: {
                type: "recaptcha2",
                sitekey: input.siteKey,
                url: input.pageUrl,
                useragent: input.userAgent ?? null
              },
              responsePayload: {
                requestId,
                data: "[masked]"
              },
              tokenMetadata: {
                length: token.length
              }
            }
          };
        }
      }

      throw new CaptchaProviderError("NopeCHA timeout aguardando token", {
        provider: this.id,
        category: "TIMEOUT",
        retryable: true,
        requestId,
        latencyMs: Math.round(performance.now() - startedAt),
        pollingCount: maxPolls,
        solveStatus: "TIMEOUT"
      });
    } catch (error) {
      if (error instanceof CaptchaProviderError) {
        throw error;
      }

      const message = error instanceof Error ? error.message : "UNKNOWN";
      throw new CaptchaProviderError(`NopeCHA failure: ${message}`, {
        provider: this.id,
        category: this.classifyFailure(message),
        retryable: this.isRetryable(message),
        latencyMs: Math.round(performance.now() - startedAt),
        solveStatus: message.toLowerCase().includes("timeout") ? "TIMEOUT" : "FAILED"
      });
    }
  }

  private classifyFailure(message: string) {
    const normalized = message.toLowerCase();
    if (normalized.includes("timeout")) {
      return "TIMEOUT";
    }
    if (normalized.includes("credit")) {
      return "INSUFFICIENT_CREDITS";
    }
    if (normalized.includes("rate")) {
      return "RATE_LIMIT";
    }
    if (normalized.includes("invalid api key") || normalized.includes("authentication")) {
      return "AUTHENTICATION";
    }
    if (normalized.includes("sitekey")) {
      return "INVALID_SITEKEY";
    }
    if (normalized.includes("url") || normalized.includes("page")) {
      return "INVALID_PAGE";
    }
    if (normalized.includes("invalid request")) {
      return "MALFORMED_CAPTCHA";
    }
    if (normalized.includes("overloaded") || normalized.includes("service unavailable")) {
      return "PROVIDER_UNAVAILABLE";
    }
    return "INVALID_RESPONSE";
  }

  private isRetryable(message: string) {
    const category = this.classifyFailure(message);
    return !["INVALID_SITEKEY", "INVALID_PAGE", "MALFORMED_CAPTCHA", "AUTHENTICATION"].includes(category);
  }
}
