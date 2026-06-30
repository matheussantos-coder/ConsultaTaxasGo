import { Injectable, ServiceUnavailableException, UnauthorizedException } from "@nestjs/common";
import { LocawebMessageStatusResult, LocawebSendMessageInput, LocawebSendMessageResult } from "@fiscal/shared";

export class LocawebSmtpClientError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly httpStatus: number,
    readonly rawResponse?: unknown
  ) {
    super(message);
  }
}

@Injectable()
export class LocawebSmtpClient {
  private readonly baseUrl = process.env.LOCAWEB_SMTP_API_BASE_URL ?? "https://api.smtplw.com.br";
  private readonly timeoutMs = Number(process.env.LOCAWEB_SMTP_TIMEOUT_MS ?? 30000);

  async sendMessage(input: LocawebSendMessageInput): Promise<LocawebSendMessageResult> {
    const token = this.getRequiredToken();
    const response = await this.fetchWithTimeout(`${this.baseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "x-auth-token": token
      },
      body: JSON.stringify(input)
    });

    const rawResponse = await this.safeParseJson(response);
    const locationHeader = response.headers.get("location");
    const providerMessageId = this.extractProviderMessageId(locationHeader);

    if (response.status === 201) {
      return {
        httpStatus: response.status,
        accepted: true,
        locationHeader,
        providerMessageId,
        rawResponse
      };
    }

    throw this.mapSendError(response.status, rawResponse);
  }

  async getMessageStatus(apiMessageId: string): Promise<LocawebMessageStatusResult> {
    const token = this.getRequiredToken();
    const response = await this.fetchWithTimeout(`${this.baseUrl}/v1/messages/${encodeURIComponent(apiMessageId)}`, {
      method: "GET",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "x-auth-token": token
      }
    });
    const rawResponse = await this.safeParseJson(response);

    return {
      httpStatus: response.status,
      providerMessageId: apiMessageId,
      found: response.ok,
      status: this.extractMessageStatus(rawResponse, response.ok),
      rawResponse
    };
  }

  extractProviderMessageId(locationHeader?: string | null) {
    if (!locationHeader) {
      return null;
    }

    try {
      const parsed = new URL(locationHeader, this.baseUrl);
      const parts = parsed.pathname.split("/").filter(Boolean);
      return parts.at(-1) ?? null;
    } catch {
      const parts = locationHeader.split("/").filter(Boolean);
      return parts.at(-1) ?? null;
    }
  }

  private getRequiredToken() {
    const token = this.sanitizeToken(process.env.LOCAWEB_SMTP_TOKEN);

    if (!token) {
      throw new UnauthorizedException("BLOCKED_MISSING_LOCAWEB_TOKEN");
    }

    return token;
  }

  private sanitizeToken(token?: string) {
    const trimmed = token?.trim();
    if (!trimmed) {
      return "";
    }

    if (
      (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'"))
    ) {
      return trimmed.slice(1, -1).trim();
    }

    return trimmed;
  }

  private async fetchWithTimeout(url: string, init: RequestInit) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      return await fetch(url, {
        ...init,
        signal: controller.signal
      });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw new ServiceUnavailableException("LOCAWEB_SMTP_TIMEOUT");
      }

      throw new ServiceUnavailableException("LOCAWEB_SMTP_UNAVAILABLE");
    } finally {
      clearTimeout(timeout);
    }
  }

  private async safeParseJson(response: Response) {
    const text = await response.text();

    if (!text) {
      return null;
    }

    try {
      return JSON.parse(text);
    } catch {
      return {
        bodyPreview: text.slice(0, 500)
      };
    }
  }

  private mapSendError(httpStatus: number, rawResponse: unknown) {
    switch (httpStatus) {
      case 400:
        return new LocawebSmtpClientError("LOCAWEB_SMTP_BAD_REQUEST", "LOCAWEB_SMTP_BAD_REQUEST", httpStatus, rawResponse);
      case 401:
        return new LocawebSmtpClientError("LOCAWEB_SMTP_UNAUTHORIZED", "LOCAWEB_SMTP_UNAUTHORIZED", httpStatus, rawResponse);
      case 403:
        return new LocawebSmtpClientError("LOCAWEB_SMTP_SENDER_NOT_CONFIRMED", "LOCAWEB_SMTP_SENDER_NOT_CONFIRMED", httpStatus, rawResponse);
      case 413:
        return new LocawebSmtpClientError("LOCAWEB_SMTP_TOO_MANY_RECIPIENTS", "LOCAWEB_SMTP_TOO_MANY_RECIPIENTS", httpStatus, rawResponse);
      case 415:
        return new LocawebSmtpClientError("LOCAWEB_SMTP_UNSUPPORTED_CONTENT_TYPE", "LOCAWEB_SMTP_UNSUPPORTED_CONTENT_TYPE", httpStatus, rawResponse);
      default:
        return new LocawebSmtpClientError("LOCAWEB_SMTP_SEND_FAILED", "LOCAWEB_SMTP_SEND_FAILED", httpStatus, rawResponse);
    }
  }

  private extractMessageStatus(rawResponse: unknown, responseOk: boolean) {
    if (!responseOk || !rawResponse || typeof rawResponse !== "object") {
      return null;
    }

    const direct = (rawResponse as Record<string, unknown>).status;
    if (typeof direct === "string" && direct.trim()) {
      return direct;
    }

    const data = (rawResponse as Record<string, unknown>).data;
    if (!data || typeof data !== "object") {
      return null;
    }

    const attributes = (data as Record<string, unknown>).attributes;
    if (!attributes || typeof attributes !== "object") {
      return null;
    }

    const nested = (attributes as Record<string, unknown>).status;
    return typeof nested === "string" && nested.trim() ? nested : null;
  }
}
