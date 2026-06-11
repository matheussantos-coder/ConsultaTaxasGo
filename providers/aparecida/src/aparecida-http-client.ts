import { Injectable } from "@nestjs/common";
import {
  NetworkProviderError,
  PortalUnavailableProviderError,
  RetryableProviderError,
  SessionExpiredProviderError
} from "@fiscal/shared";
import { resolveAparecidaEndpoints } from "./aparecida-endpoints";
import {
  AparecidaHttpRequestOptions,
  AparecidaHttpResponse
} from "./aparecida-types";
import { AparecidaSessionService } from "./aparecida-session.service";
import { AparecidaSignatureService } from "./aparecida-signature.service";

@Injectable()
export class AparecidaHttpClient {
  private readonly endpoints = resolveAparecidaEndpoints();
  private readonly timeoutMs = Number(process.env.APARECIDA_REQUEST_TIMEOUT_MS || "30000");

  constructor(
    private readonly sessionService: AparecidaSessionService,
    private readonly signatureService: AparecidaSignatureService
  ) {}

  async get<T>(url: string, options: Omit<AparecidaHttpRequestOptions, "method" | "url"> = {}) {
    return this.request<T>({ ...options, method: "GET", url });
  }

  async post<T>(url: string, body?: unknown, options: Omit<AparecidaHttpRequestOptions, "method" | "url" | "body"> = {}) {
    return this.request<T>({ ...options, method: "POST", url, body });
  }

  async request<T>(options: AparecidaHttpRequestOptions): Promise<AparecidaHttpResponse<T>> {
    const maxAttempts = this.shouldRetry(options.method) ? 2 : 1;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await this.performRequest<T>(options);
      } catch (error) {
        lastError = error;
        if (!(error instanceof RetryableProviderError) || attempt >= maxAttempts) {
          throw error;
        }
      }
    }

    throw lastError;
  }

  buildHeadersForTest(token: string, method: "GET" | "POST", extraHeaders: Record<string, string> = {}) {
    const signature = this.signatureService.buildHeaders(1717336800000);
    return {
      accept: "application/json, text/plain, */*",
      "content-type": "application/json;charset=UTF-8",
      "x-client-id": "sig-frontend",
      "x-id": "sig",
      "x-modulo": "24",
      "x-origin": "https://sigp.aparecida.go.gov.br",
      "x-url": this.endpoints.CONSULTATION_URL,
      "x-auth-token": token,
      "x-timestamp": signature.timestamp,
      ...(signature.signature ? { "x-request-signature": signature.signature } : {}),
      method,
      ...extraHeaders
    };
  }

  private async performRequest<T>(options: AparecidaHttpRequestOptions): Promise<AparecidaHttpResponse<T>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs || this.timeoutMs);

    try {
      const headers = await this.composeHeaders(options);
      const response = await fetch(options.url, {
        method: options.method,
        headers,
        body: options.body == null ? undefined : JSON.stringify(options.body),
        signal: controller.signal
      });

      if (response.status === 401) {
        throw new SessionExpiredProviderError("Aparecida endpoint returned 401");
      }

      if (response.status >= 500) {
        throw new RetryableProviderError(`Aparecida transient HTTP ${response.status}`);
      }

      if (!response.ok) {
        throw new PortalUnavailableProviderError(`Aparecida endpoint failed with HTTP ${response.status}`);
      }

      const text = await response.text();
      const data = text ? JSON.parse(text) as T : (null as T);

      return {
        status: response.status,
        headers: response.headers,
        data
      };
    } catch (error) {
      if (
        error instanceof SessionExpiredProviderError
        || error instanceof RetryableProviderError
        || error instanceof PortalUnavailableProviderError
      ) {
        throw error;
      }
      if (error instanceof Error && error.name === "AbortError") {
        throw new RetryableProviderError("Aparecida HTTP timeout");
      }
      throw new NetworkProviderError(
        error instanceof Error ? error.message : "Aparecida HTTP network failure"
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private async composeHeaders(options: AparecidaHttpRequestOptions) {
    const signatureHeaders = this.signatureService.buildHeaders();
    const token = options.includeAuthToken === false ? null : await this.sessionService.getToken();

    return {
      accept: "application/json, text/plain, */*",
      "content-type": "application/json;charset=UTF-8",
      "x-client-id": "sig-frontend",
      "x-id": "sig",
      "x-modulo": "24",
      "x-origin": "https://sigp.aparecida.go.gov.br",
      "x-url": this.endpoints.CONSULTATION_URL,
      ...(token ? { "x-auth-token": token } : {}),
      "x-timestamp": signatureHeaders.timestamp,
      ...(options.includeSignature === false || !signatureHeaders.signature
        ? {}
        : { "x-request-signature": signatureHeaders.signature }),
      method: options.method,
      ...(options.headers || {})
    };
  }

  private shouldRetry(method: "GET" | "POST") {
    return method === "GET" || method === "POST";
  }
}
