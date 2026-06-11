import { performance } from "perf_hooks";
import { Inject, Injectable } from "@nestjs/common";
import {
  GOIANIA_PROTOCOL_BASE_URL,
  PROTOCOL_STEP_KINDS,
  PROVIDER_RUNTIME_TOKEN,
  REPLAY_STATUSES,
  ProviderExecutionContext,
  ProviderRuntimeBridge
} from "@fiscal/shared";

@Injectable()
export class GoianiaHttpClientPrototypeService {
  readonly dueDateServiceUrl =
    "https://outdesvcontrol.goiania.go.gov.br/SISARRWebService/rest/ConsultaDatasPagamentoDuam/Consulta";

  constructor(
    @Inject(PROVIDER_RUNTIME_TOKEN)
    private readonly runtime: ProviderRuntimeBridge
  ) {}

  async fetchDueDateService(
    context: ProviderExecutionContext,
    input?: {
      cookies?: Array<{ name: string; value: string; domain?: string; path?: string }>;
      correlationLabel?: string;
    }
  ) {
    const startedAt = performance.now();
    const cookieHeader = this.serializeCookies(input?.cookies);

    try {
      const response = await fetch(this.dueDateServiceUrl, {
        method: "GET",
        headers: {
          accept: "application/json, text/javascript, */*; q=0.01",
          referer: "https://www4.goiania.go.gov.br/",
          ...(cookieHeader ? { cookie: cookieHeader } : {})
        }
      });
      const body = await response.text();
      const durationMs = Math.round(performance.now() - startedAt);
      const parsedDates = this.parseDueDateResponse(body);

      await this.runtime.persistProtocolStep(context, {
        stepKey: `${input?.correlationLabel ?? "due-date"}-service`,
        stepKind: PROTOCOL_STEP_KINDS.DUE_DATE_SERVICE,
        sequence: 2,
        requestUrl: this.dueDateServiceUrl,
        requestMethod: "GET",
        requestHeaders: {
          accept: "application/json, text/javascript, */*; q=0.01",
          referer: "https://www4.goiania.go.gov.br/",
          ...(cookieHeader ? { cookie: "[masked]" } : {})
        },
        responseStatus: response.status,
        responseHeaders: Object.fromEntries(response.headers.entries()),
        responseBodyPreview: body.slice(0, 1200),
        metadata: {
          durationMs,
          parsedDatesCount: parsedDates.length
        }
      });

      return {
        ok: response.ok,
        status: response.status,
        body,
        headers: Object.fromEntries(response.headers.entries()),
        durationMs,
        parsedDates
      };
    } catch (error) {
      const durationMs = Math.round(performance.now() - startedAt);
      await this.runtime.persistProtocolStep(context, {
        stepKey: `${input?.correlationLabel ?? "due-date"}-service-failed`,
        stepKind: PROTOCOL_STEP_KINDS.DUE_DATE_SERVICE,
        sequence: 2,
        requestUrl: this.dueDateServiceUrl,
        requestMethod: "GET",
        metadata: {
          durationMs,
          failure: error instanceof Error ? error.message : "unknown"
        }
      });

      return {
        ok: false,
        status: null,
        body: null,
        headers: null,
        durationMs,
        parsedDates: [] as string[],
        errorMessage: error instanceof Error ? error.message : "unknown"
      };
    }
  }

  async replayFormPost(
    context: ProviderExecutionContext,
    input: {
      requestUrl?: string;
      form: Record<string, string>;
      headers?: Record<string, string>;
      cookies?: Array<{ name: string; value: string; domain?: string; path?: string }>;
      traceId?: string | null;
      scenario: string;
    }
  ) {
    const requestUrl = input.requestUrl ?? `${GOIANIA_PROTOCOL_BASE_URL}/scarr34000f0.asp`;
    const startedAt = performance.now();
    const encodedForm = new URLSearchParams(input.form).toString();
    const cookieHeader = this.serializeCookies(input.cookies);

    const replayAttempt = await this.runtime.persistReplayAttempt(context, {
      traceId: input.traceId ?? null,
      requestUrl,
      requestMethod: "POST",
      requestHeaders: {
        "content-type": "application/x-www-form-urlencoded",
        ...(cookieHeader ? { cookie: "[masked]" } : {}),
        ...(input.headers ?? {})
      },
      requestBody: input.form,
      status: REPLAY_STATUSES.SKIPPED,
      metadata: {
        scenario: input.scenario
      }
    });

    try {
      const response = await fetch(requestUrl, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          ...(cookieHeader ? { cookie: cookieHeader } : {}),
          ...(input.headers ?? {})
        },
        body: encodedForm
      });
      const body = await response.text();
      const durationMs = Math.round(performance.now() - startedAt);

      await this.runtime.persistReplayResult(context, {
        replayAttemptId: replayAttempt.id,
        requestUrl,
        requestMethod: "POST",
        requestHeaders: {
          "content-type": "application/x-www-form-urlencoded",
          ...(cookieHeader ? { cookie: "[masked]" } : {}),
          ...(input.headers ?? {})
        },
        requestBody: input.form,
        responseStatus: response.status,
        responseHeaders: Object.fromEntries(response.headers.entries()),
        responseBodyPreview: body.slice(0, 1200),
        durationMs,
        status: response.ok ? REPLAY_STATUSES.SUCCESS : REPLAY_STATUSES.FAILED,
        metadata: {
          scenario: input.scenario,
          finalUrl: response.url
        }
      });

      await this.runtime.persistProtocolStep(context, {
        stepKey: `${input.scenario}-post`,
        stepKind: PROTOCOL_STEP_KINDS.CONSULTATION_SUBMIT,
        sequence: 3,
        requestUrl,
        requestMethod: "POST",
        requestHeaders: {
          "content-type": "application/x-www-form-urlencoded",
          ...(cookieHeader ? { cookie: "[masked]" } : {}),
          ...(input.headers ?? {})
        },
        requestBody: input.form,
        responseStatus: response.status,
        responseHeaders: Object.fromEntries(response.headers.entries()),
        responseBodyPreview: body.slice(0, 1200),
        metadata: {
          scenario: input.scenario,
          durationMs,
          finalUrl: response.url
        }
      });

      return {
        status: response.status,
        ok: response.ok,
        url: response.url,
        headers: Object.fromEntries(response.headers.entries()),
        body,
        durationMs
      };
    } catch (error) {
      const durationMs = Math.round(performance.now() - startedAt);
      await this.runtime.persistReplayResult(context, {
        replayAttemptId: replayAttempt.id,
        requestUrl,
        requestMethod: "POST",
        requestHeaders: {
          "content-type": "application/x-www-form-urlencoded",
          ...(cookieHeader ? { cookie: "[masked]" } : {}),
          ...(input.headers ?? {})
        },
        requestBody: input.form,
        durationMs,
        status: REPLAY_STATUSES.FAILED,
        metadata: {
          scenario: input.scenario,
          failure: error instanceof Error ? error.message : "unknown"
        }
      });

      return {
        status: null,
        ok: false,
        url: requestUrl,
        headers: null,
        body: null,
        durationMs,
        errorMessage: error instanceof Error ? error.message : "unknown"
      };
    }
  }

  parseDueDateResponse(body: string) {
    try {
      const parsed = JSON.parse(body);
      if (!Array.isArray(parsed)) {
        return [];
      }

      return parsed
        .map((value) => String(value))
        .filter((value) => /^\d{4}-\d{2}-\d{2}$|^\d{2}\/\d{2}\/\d{4}$/.test(value));
    } catch {
      return [];
    }
  }

  private serializeCookies(cookies?: Array<{ name: string; value: string }>) {
    if (!cookies?.length) {
      return "";
    }

    return cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
  }
}
