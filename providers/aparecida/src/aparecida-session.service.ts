import { Injectable } from "@nestjs/common";
import {
  AuthProviderError,
  NetworkProviderError,
  PortalUnavailableProviderError,
  RetryableProviderError,
  SessionExpiredProviderError
} from "@fiscal/shared";
import { resolveAparecidaEndpoints } from "./aparecida-endpoints";
import { AparecidaSession } from "./aparecida-types";

@Injectable()
export class AparecidaSessionService {
  private session: AparecidaSession | null = null;
  private readonly endpoints = resolveAparecidaEndpoints();
  private readonly timeoutMs = Number(process.env.APARECIDA_REQUEST_TIMEOUT_MS || "30000");

  async bootstrap(): Promise<AparecidaSession> {
    await this.fetchJson<Record<string, unknown>>(this.endpoints.GET_DADOS_OBRIGATORIOS, {
      method: "GET"
    });

    const bootstrapPayload = {
      modulo: "servicosonline",
      token: "d5e5f85abdcfc21cddfc97e1fc6372db0445629f86b1a22a772a58d753bb40f8"
    };
    const response = await this.fetchJson<Record<string, unknown>>(this.endpoints.VALIDAR_LOGIN_PUBLICO, {
      method: "POST",
      headers: {
        accept: "application/json, text/plain, */*",
        "content-type": "application/json;charset=UTF-8",
        "x-client-id": "sig-frontend",
        "x-id": "sig",
        "x-modulo": "24",
        "x-origin": "https://sigp.aparecida.go.gov.br",
        "x-url": this.endpoints.CONSULTATION_URL,
        method: "POST"
      },
      body: JSON.stringify(bootstrapPayload)
    });

    const bodyToken = typeof response.data?.token === "string" ? response.data.token : null;
    const headerToken = response.headers.get("x-auth-token");
    const token = headerToken || bodyToken;

    if (!token) {
      throw new AuthProviderError("Aparecida public bootstrap returned no x-auth-token");
    }

    this.session = {
      token,
      moduleCode: "24",
      login: typeof response.data?.login === "string" ? response.data.login : null,
      bootstrapAt: new Date().toISOString(),
      headersToken: headerToken
    };

    return this.session;
  }

  async getToken(): Promise<string> {
    if (!this.session) {
      await this.bootstrap();
    }

    if (!this.session?.token) {
      throw new AuthProviderError("Aparecida session token unavailable");
    }

    return this.session.token;
  }

  async keepAlive(): Promise<void> {
    const token = await this.getToken();
    await this.fetchJson(this.endpoints.KEEP_ALIVE, {
      method: "GET",
      headers: {
        accept: "application/json, text/plain, */*",
        "x-auth-token": token,
        "x-client-id": "sig-frontend",
        "x-id": "sig",
        "x-modulo": "24",
        "x-origin": "https://sigp.aparecida.go.gov.br",
        "x-url": this.endpoints.CONSULTATION_URL,
        method: "GET"
      }
    });
  }

  private async fetchJson<T>(url: string, init: RequestInit): Promise<{ data: T; headers: Headers }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await fetch(url, {
        ...init,
        signal: controller.signal
      });

      if (response.status === 401) {
        this.session = null;
        throw new SessionExpiredProviderError("Aparecida session expired during bootstrap");
      }

      if (!response.ok) {
        throw new PortalUnavailableProviderError(`Aparecida bootstrap failed with HTTP ${response.status}`);
      }

      const text = await response.text();
      const data = text ? JSON.parse(text) as T : (null as T);
      return { data, headers: response.headers };
    } catch (error) {
      if (error instanceof SessionExpiredProviderError || error instanceof PortalUnavailableProviderError) {
        throw error;
      }
      if (error instanceof Error && error.name === "AbortError") {
        throw new RetryableProviderError("Aparecida bootstrap timeout");
      }
      throw new NetworkProviderError(
        error instanceof Error ? error.message : "Aparecida bootstrap network failure"
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
