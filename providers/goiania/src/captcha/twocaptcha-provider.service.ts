import { performance } from "perf_hooks";
import { Injectable } from "@nestjs/common";
import { APIError, Solver } from "@2captcha/captcha-solver";
import { CAPTCHA_PROVIDER_IDS, ProviderExecutionContext } from "@fiscal/shared";
import {
  CaptchaProvider,
  CaptchaProviderError,
  CaptchaProviderExecutionOptions,
  CaptchaProviderSolveResult,
  CaptchaSolveRecaptchaInput
} from "./captcha-provider.interface";

interface SolverFactory {
  recaptcha(input: {
    pageurl: string;
    googlekey: string;
    userAgent?: string;
    cookies?: string;
    invisible?: 0 | 1;
  }): Promise<{ id: string; data: string }>;
}

@Injectable()
export class TwoCaptchaProviderService implements CaptchaProvider {
  readonly id = CAPTCHA_PROVIDER_IDS.TWOCAPTCHA;
  solverFactory: (apiKey: string, pollingIntervalMs: number) => SolverFactory;

  constructor() {
    this.solverFactory = (apiKey, pollingIntervalMs) => new Solver(apiKey, pollingIntervalMs);
  }

  isConfigured() {
    return Boolean(this.readApiKey());
  }

  async solveRecaptcha(
    _context: ProviderExecutionContext,
    input: CaptchaSolveRecaptchaInput,
    options: CaptchaProviderExecutionOptions
  ): Promise<CaptchaProviderSolveResult> {
    const apiKey = this.readApiKey();
    const pollingIntervalMs = this.readPositiveNumber(process.env.TWOCAPTCHA_POLLING_INTERVAL_MS, 5_000);

    if (!apiKey) {
      throw new CaptchaProviderError("TWOCAPTCHA_API_KEY_MISSING", {
        provider: this.id,
        category: "PROVIDER_UNAVAILABLE",
        retryable: false,
        solveStatus: "FAILED"
      });
    }

    const startedAt = performance.now();

    try {
      const solver = this.solverFactory(apiKey, pollingIntervalMs);
      const result = await this.withTimeout(
        solver.recaptcha({
          pageurl: input.pageUrl,
          googlekey: input.siteKey,
          userAgent: input.userAgent,
          cookies: input.cookies,
          invisible: input.invisible ? 1 : 0
        }),
        options.timeoutMs
      );
      const latencyMs = Math.round(performance.now() - startedAt);

      return {
        provider: this.id,
        requestId: result.id,
        token: result.data,
        latencyMs,
        pollingCount: Math.max(1, Math.ceil(latencyMs / pollingIntervalMs)),
        retriesUsed: 1,
        solveStatus: "TOKEN_RECEIVED",
        metadata: {
          requestPayload: {
            pageurl: input.pageUrl,
            googlekey: input.siteKey,
            invisible: input.invisible ? 1 : 0,
            userAgent: input.userAgent ?? null,
            cookies: input.cookies ? "[masked]" : null
          },
          responsePayload: {
            id: result.id,
            data: "[masked]"
          },
          tokenMetadata: {
            length: result.data.length
          }
        }
      };
    } catch (error) {
      const latencyMs = Math.round(performance.now() - startedAt);
      const failureReason = this.describeError(error);

      throw new CaptchaProviderError(`2Captcha failure: ${failureReason}`, {
        provider: this.id,
        category: this.classifyFailure(failureReason),
        retryable: this.isRetryable(failureReason),
        latencyMs,
        solveStatus: failureReason === "TIMEOUT" ? "TIMEOUT" : "FAILED",
        metadata: {
          requestPayload: {
            pageurl: input.pageUrl,
            googlekey: input.siteKey,
            invisible: input.invisible ? 1 : 0,
            userAgent: input.userAgent ?? null,
            cookies: input.cookies ? "[masked]" : null
          }
        }
      });
    }
  }

  private readPositiveNumber(value: string | undefined, fallback: number) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  }

  private readApiKey() {
    return process.env.TWOCAPTCHA_API_KEY?.trim() || process.env.TWO_CAPTCHA_API_KEY?.trim() || "";
  }

  private async withTimeout<T>(promise: Promise<T>, timeoutMs: number) {
    let timeoutHandle: NodeJS.Timeout | undefined;

    try {
      return await Promise.race([
        promise,
        new Promise<T>((_, reject) => {
          timeoutHandle = setTimeout(() => reject(new Error("TIMEOUT")), timeoutMs);
        })
      ]);
    } finally {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }
    }
  }

  private describeError(error: unknown) {
    if (error instanceof APIError) {
      return error.err;
    }

    if (error instanceof Error) {
      return error.message;
    }

    return "UNKNOWN";
  }

  private classifyFailure(reason: string) {
    const normalized = reason.toUpperCase();
    if (normalized.includes("TIMEOUT")) {
      return "TIMEOUT";
    }
    if (normalized.includes("ZERO_BALANCE") || normalized.includes("NO_CREDIT")) {
      return "INSUFFICIENT_CREDITS";
    }
    if (normalized.includes("WRONG_GOOGLEKEY") || normalized.includes("SITEKEY")) {
      return "INVALID_SITEKEY";
    }
    if (normalized.includes("PAGEURL") || normalized.includes("URL")) {
      return "INVALID_PAGE";
    }
    if (normalized.includes("NO_SLOT") || normalized.includes("IP_BLOCKED")) {
      return "RATE_LIMIT";
    }
    if (normalized.includes("BAD_PARAMETERS") || normalized.includes("RECAPTCHA_INVALID_SITEKEY")) {
      return "MALFORMED_CAPTCHA";
    }
    if (normalized.includes("ERROR_BAD_PROXY") || normalized.includes("ERROR_PROXY")) {
      return "PROVIDER_UNAVAILABLE";
    }
    return "INVALID_RESPONSE";
  }

  private isRetryable(reason: string) {
    const category = this.classifyFailure(reason);
    return !["INVALID_SITEKEY", "INVALID_PAGE", "MALFORMED_CAPTCHA"].includes(category);
  }
}
