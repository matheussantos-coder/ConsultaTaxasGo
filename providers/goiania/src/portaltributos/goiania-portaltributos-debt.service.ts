import { Inject, Injectable } from "@nestjs/common";
import {
  EXECUTION_EVENT_TYPES,
  PROTOCOL_STEP_KINDS,
  PROVIDER_RUNTIME_TOKEN,
  ProviderExecutionContext,
  ProviderRuntimeBridge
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

  waitForDebtsResponse(browserContext: BrowserContext) {
    return browserContext.waitForEvent("response", {
      predicate: (response) => response.url().includes("DataActionConsultaDebitos"),
      timeout: 120000
    });
  }

  waitForDebtDetailResponse(browserContext: BrowserContext) {
    return browserContext.waitForEvent("response", {
      predicate: (response) => response.url().includes("ServiceAPIConsultaDebito"),
      timeout: 120000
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
}
