import { CaptchaProviderIdValue, ProviderExecutionContext } from "@fiscal/shared";

export type CaptchaFailureCategory =
  | "TIMEOUT"
  | "INSUFFICIENT_CREDITS"
  | "PROVIDER_UNAVAILABLE"
  | "RATE_LIMIT"
  | "INVALID_RESPONSE"
  | "INVALID_SITEKEY"
  | "INVALID_PAGE"
  | "MALFORMED_CAPTCHA"
  | "AUTHENTICATION"
  | "UNKNOWN";

export interface CaptchaSolveRecaptchaInput {
  pageUrl: string;
  siteKey: string;
  userAgent?: string;
  cookies?: string;
  invisible?: boolean;
  enterprise?: boolean;
  dataS?: string | null;
}

export interface CaptchaProviderExecutionOptions {
  timeoutMs: number;
  maxRetries: number;
}

export interface CaptchaProviderSolveResult {
  provider: CaptchaProviderIdValue;
  requestId: string | null;
  token: string;
  latencyMs: number;
  pollingCount: number;
  retriesUsed: number;
  solveStatus: "TOKEN_RECEIVED";
  metadata?: Record<string, unknown>;
}

export interface CaptchaProviderFailureDetails {
  provider: CaptchaProviderIdValue;
  category: CaptchaFailureCategory;
  retryable: boolean;
  requestId?: string | null;
  latencyMs?: number | null;
  pollingCount?: number | null;
  solveStatus: "FAILED" | "TIMEOUT";
  metadata?: Record<string, unknown>;
}

export interface CaptchaProvider {
  readonly id: CaptchaProviderIdValue;
  isConfigured(): boolean;
  solveRecaptcha(
    context: ProviderExecutionContext,
    input: CaptchaSolveRecaptchaInput,
    options: CaptchaProviderExecutionOptions
  ): Promise<CaptchaProviderSolveResult>;
}

export class CaptchaProviderError extends Error {
  readonly provider: CaptchaProviderIdValue;
  readonly category: CaptchaFailureCategory;
  readonly retryable: boolean;
  readonly requestId: string | null;
  readonly latencyMs: number | null;
  readonly pollingCount: number | null;
  readonly solveStatus: "FAILED" | "TIMEOUT";
  readonly metadata: Record<string, unknown> | null;

  constructor(message: string, details: CaptchaProviderFailureDetails) {
    super(message);
    this.name = "CaptchaProviderError";
    this.provider = details.provider;
    this.category = details.category;
    this.retryable = details.retryable;
    this.requestId = details.requestId ?? null;
    this.latencyMs = details.latencyMs ?? null;
    this.pollingCount = details.pollingCount ?? null;
    this.solveStatus = details.solveStatus;
    this.metadata = details.metadata ?? null;
  }
}

export function isCaptchaProviderError(error: unknown): error is CaptchaProviderError {
  return error instanceof CaptchaProviderError;
}
