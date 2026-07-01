import { Inject, Injectable } from "@nestjs/common";
import {
  BlockedProviderError,
  EXECUTION_EVENT_TYPES,
  PROTOCOL_STEP_KINDS,
  PROVIDER_RUNTIME_TOKEN,
  ProviderExecutionContext,
  ProviderRuntimeBridge,
  TimeoutProviderError
} from "@fiscal/shared";
import { BrowserContext, Response } from "playwright";

interface DebtListItem {
  Rubrica: number;
  DescricaoRubrica: string;
  TipoRubrica: number;
  Ano: number;
  Parcela: number;
  Vencimento: string;
  Debito: string;
  Acrescimos: string;
  Total: string;
}

interface DebtDetailPayload {
  DebitoCodigo: string;
  ContribuinteNome: string;
  TributoCodigo: string;
  TributoDescricao: string;
  DebitoReferencia: string;
  DebitoVencimento: string;
  DebitoExercicio: string;
  DebitoParcela: string;
  DuamEmissao: string;
  DuamValidade: string;
  DuamRecolhimento?: string;
  DuamTotal: string;
  DuamMulta: string;
  DuamJuros: string;
  DuamDescontos: string;
  [key: string]: unknown;
}

@Injectable()
export class GoianiaPortalTributosDebtService {
  constructor(
    @Inject(PROVIDER_RUNTIME_TOKEN)
    private readonly runtime: ProviderRuntimeBridge
  ) {}

  waitForDebtsResponse(
    browserContext: BrowserContext,
    context?: ProviderExecutionContext
  ) {
    return this.waitForPortalResponse(browserContext, {
      context,
      stage: "debts-list",
      targetUrlPart: "DataActionConsultaDebitos",
      timeoutMs: this.readPositiveNumber(process.env.GOIANIA_DEBTS_RESPONSE_TIMEOUT_MS, 45_000),
      terminalOnTimeout: false
    });
  }

  waitForDebtDetailResponse(
    browserContext: BrowserContext,
    context?: ProviderExecutionContext
  ) {
    return this.waitForPortalResponse(browserContext, {
      context,
      stage: "debt-detail",
      targetUrlPart: "ServiceAPIConsultaDebito",
      timeoutMs: this.readPositiveNumber(process.env.GOIANIA_DEBT_DETAIL_RESPONSE_TIMEOUT_MS, 30_000),
      terminalOnTimeout: true
    });
  }

  async captureDebtsResponse(
    context: ProviderExecutionContext,
    response: Response
  ) {
    const requestJson = this.readRequestJson(response);
    const responseJson = await response.json();
    const debtItems = (((responseJson?.data as Record<string, unknown> | undefined)?.DadosDebitos as Record<string, unknown> | undefined)?.Debitos as { List?: DebtListItem[] } | undefined)?.List ?? [];
    const ownerName = (((responseJson?.data as Record<string, unknown> | undefined)?.DadosDebitos as Record<string, unknown> | undefined)?.NomeContribuinte as string | undefined) ?? null;

    await this.runtime.persistProtocolStep(context, {
      stepKey: "portaltributos-dataaction-consulta-debitos",
      stepKind: PROTOCOL_STEP_KINDS.DEBTS_SCREEN,
      sequence: 5,
      requestUrl: response.url(),
      requestMethod: response.request().method(),
      requestHeaders: this.filterHeaders(response.request().headers()),
      requestBody: requestJson,
      responseStatus: response.status(),
      responseHeaders: this.filterHeaders(response.headers()),
      responseBodyPreview: JSON.stringify(responseJson),
      metadata: {
        debtsCount: debtItems.length,
        ownerName
      }
    });

    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.PORTALTRIBUTOS_DEBTS_DETECTED,
      level: "INFO",
      message: "PortalTributos returned debts list",
      metadata: {
        debtsCount: debtItems.length,
        ownerName
      }
    });

    return {
      requestJson,
      responseJson,
      ownerName,
      debts: debtItems
    };
  }

  async captureDebtDetailResponse(
    context: ProviderExecutionContext,
    response: Response
  ) {
    const requestJson = this.readRequestJson(response);
    const responseJson = await response.json();
    const detail = ((responseJson?.data as Record<string, unknown> | undefined)?.Debito as DebtDetailPayload | undefined) ?? null;

    await this.runtime.persistProtocolStep(context, {
      stepKey: "portaltributos-serviceapi-consulta-debito",
      stepKind: PROTOCOL_STEP_KINDS.EMISSION,
      sequence: 6,
      requestUrl: response.url(),
      requestMethod: response.request().method(),
      requestHeaders: this.filterHeaders(response.request().headers()),
      requestBody: requestJson,
      responseStatus: response.status(),
      responseHeaders: this.filterHeaders(response.headers()),
      responseBodyPreview: JSON.stringify(responseJson),
      metadata: {
        debitoCodigo: detail?.DebitoCodigo ?? null,
        contribuinteNome: detail?.ContribuinteNome ?? null
      }
    });

    return {
      requestJson,
      responseJson,
      detail
    };
  }

  private readRequestJson(response: Response) {
    try {
      return response.request().postDataJSON() as Record<string, unknown>;
    } catch {
      return {
        raw: response.request().postData() ?? null
      };
    }
  }

  private filterHeaders(headers: Record<string, string>) {
    return Object.fromEntries(
      Object.entries(headers).filter(([key]) => !/cookie|authorization/i.test(key))
    );
  }

  private waitForPortalResponse(
    browserContext: BrowserContext,
    input: {
      context?: ProviderExecutionContext;
      stage: string;
      targetUrlPart: string;
      timeoutMs: number;
      terminalOnTimeout: boolean;
    }
  ) {
    const startedAt = Date.now();

    return new Promise<Response>((resolve, reject) => {
      let completed = false;
      const timer = setTimeout(() => {
        if (completed) {
          return;
        }

        completed = true;
        browserContext.off("response", handler);
        const durationMs = Date.now() - startedAt;
        void this.emitPortalResponseEvent(input.context, {
          stage: input.stage,
          matched: false,
          durationMs,
          timeoutMs: input.timeoutMs,
          error: "RESPONSE_TIMEOUT",
          targetUrlPart: input.targetUrlPart
        });
        const message = `GOIANIA_${input.stage.toUpperCase().replace(/-/g, "_")}_RESPONSE_TIMEOUT: ${input.targetUrlPart} not received within ${input.timeoutMs}ms`;
        reject(input.terminalOnTimeout ? new BlockedProviderError(message) : new TimeoutProviderError(message));
      }, input.timeoutMs);

      const handler = (response: Response) => {
        const request = response.request();
        const url = response.url();
        const isRelevant = url.includes(input.targetUrlPart) || /PortalTributos|ServiceAPI|DataAction/i.test(url);

        if (isRelevant) {
          void this.emitPortalResponseEvent(input.context, {
            stage: input.stage,
            matched: url.includes(input.targetUrlPart),
            url,
            method: request.method(),
            status: response.status(),
            resourceType: request.resourceType(),
            contentType: response.headers()["content-type"] ?? null,
            durationMs: Date.now() - startedAt,
            targetUrlPart: input.targetUrlPart
          });
        }

        if (!url.includes(input.targetUrlPart) || completed) {
          return;
        }

        completed = true;
        clearTimeout(timer);
        browserContext.off("response", handler);
        resolve(response);
      };

      browserContext.on("response", handler);
    });
  }

  private async emitPortalResponseEvent(
    context: ProviderExecutionContext | undefined,
    metadata: Record<string, unknown>
  ) {
    if (!context) {
      return;
    }

    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.PROTOCOL_STEP_CAPTURED,
      level: metadata.error ? "ERROR" : "INFO",
      message: "PortalTributos response observed",
      metadata: {
        executionStage: "goiania_response_wait",
        ...metadata
      }
    });
  }

  private readPositiveNumber(raw: string | undefined, fallback: number) {
    const value = Number(raw ?? "");
    return Number.isFinite(value) && value > 0 ? value : fallback;
  }
}
