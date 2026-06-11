import { Injectable } from "@nestjs/common";
import { MunicipalProvider, ProviderExecutionPayload } from "@fiscal/shared";
import { AparecidaDebtMapper } from "./aparecida-debt.mapper";
import { AparecidaDebtService } from "./aparecida-debt.service";
import { AparecidaProviderExecutionResult, AparecidaTaxpayer } from "./aparecida-types";
import { AparecidaSessionService } from "./aparecida-session.service";
import { AparecidaTaxpayerService } from "./aparecida-taxpayer.service";

@Injectable()
export class AparecidaProvider implements MunicipalProvider {
  readonly code = "aparecida";
  private readonly capabilities = {
    supportsDebtSearch: true as const,
    supportsGuideGeneration: true as const,
    guideGenerationMode: "browser-assisted" as const,
    supportsPix: true as const,
    supportsPdfDownload: true as const
  };

  constructor(
    private readonly sessionService: AparecidaSessionService,
    private readonly taxpayerService: AparecidaTaxpayerService,
    private readonly debtService: AparecidaDebtService,
    private readonly debtMapper: AparecidaDebtMapper
  ) {}

  async executeConsultation(payload: ProviderExecutionPayload): Promise<AparecidaProviderExecutionResult> {
    const bootstrapStartedAt = Date.now();
    await payload.runtime?.emitOperationalEvent({
      name: "PROVIDER_BOOTSTRAP_STARTED",
      message: "Aparecida public bootstrap started"
    });
    await this.sessionService.bootstrap();
    await payload.runtime?.emitOperationalEvent({
      name: "PROVIDER_BOOTSTRAP_COMPLETED",
      message: "Aparecida public bootstrap completed",
      durationMs: Date.now() - bootstrapStartedAt
    });

    const taxpayerSearchStartedAt = Date.now();
    await payload.runtime?.emitOperationalEvent({
      name: "TAXPAYER_SEARCH_STARTED",
      message: "Aparecida taxpayer search started"
    });
    const attributes = await this.taxpayerService.carregarAtributos();
    const taxpayers = await this.taxpayerService.pesquisarContribuintes(payload.municipalRegistration);
    await payload.runtime?.emitOperationalEvent({
      name: "TAXPAYER_SEARCH_COMPLETED",
      message: "Aparecida taxpayer search completed",
      durationMs: Date.now() - taxpayerSearchStartedAt,
      metadata: {
        taxpayerCount: taxpayers.length
      }
    });
    const selectedTaxpayer = taxpayers[0];

    if (!selectedTaxpayer) {
      return {
        requestPayload: {
          provider: this.code,
          municipalRegistration: payload.municipalRegistration,
          correlationId: payload.correlationId
        },
        responsePayload: {
          provider: this.code,
          municipalRegistration: payload.municipalRegistration,
          generatedAt: new Date().toISOString(),
          correlationId: payload.correlationId,
          debts: []
        },
        metadata: {
          mode: "http-first",
          logicalStatus: "taxpayer_not_found",
          contractStatus: "NO_TAXPAYER_FOUND",
          reason: "taxpayer_not_found",
          taxpayerCount: 0,
          attributes,
          capabilities: this.capabilities
        },
        partial: false
      };
    }

    const enrichedTaxpayer = await this.enrichTaxpayer(selectedTaxpayer);
    const debtSearchStartedAt = Date.now();
    await payload.runtime?.emitOperationalEvent({
      name: "DEBT_SEARCH_STARTED",
      message: "Aparecida debt search started"
    });
    const debtResponse = await this.debtService.pesquisarDebitos(enrichedTaxpayer);
    const mapped = this.debtMapper.map(debtResponse);
    await payload.runtime?.emitOperationalEvent({
      name: "DEBT_SEARCH_COMPLETED",
      message: "Aparecida debt search completed",
      durationMs: Date.now() - debtSearchStartedAt,
      debtCount: mapped.debts.length
    });

    return {
      requestPayload: {
        provider: this.code,
        municipalRegistration: payload.municipalRegistration,
        correlationId: payload.correlationId,
        selectedTaxpayer: enrichedTaxpayer
      },
      responsePayload: {
        provider: this.code,
        municipalRegistration: payload.municipalRegistration,
        generatedAt: new Date().toISOString(),
        correlationId: payload.correlationId,
        ownerName: selectedTaxpayer.nome,
        debts: mapped.debts
      },
      metadata: {
        mode: "http-first",
        logicalStatus: mapped.debts.length ? "ok" : "no_open_debts",
        contractStatus: mapped.contractStatus,
        taxpayerCount: taxpayers.length,
        selectedTaxpayer: enrichedTaxpayer,
        attributes,
        capabilities: this.capabilities,
        inscricoes: String(enrichedTaxpayer.inscricao),
        reportConfig: {
          nomeRelatorio: enrichedTaxpayer.nomeRelatorioOriginal || "",
          formatoRelatorio: enrichedTaxpayer.formato || "",
          endereco: enrichedTaxpayer.endereco || ""
        },
        rawTotals: {
          valor_total_desconto: debtResponse.valor_total_desconto,
          valor_total_debito: debtResponse.valor_total_debito,
          valor_total: debtResponse.valor_total
        }
      },
      partial: false
    };
  }

  private async enrichTaxpayer(taxpayer: AparecidaTaxpayer): Promise<AparecidaTaxpayer> {
    const inscricoes = await this.debtService.getInscricoesDoContribuinte(taxpayer.ccp);
    await this.debtService.atualizaDividaContribuinte(taxpayer.ccp);
    const reportConfig = await this.debtService.getDadosRelatorioExtratoDivida();

    return {
      ...taxpayer,
      inscricao: Array.isArray(inscricoes) ? inscricoes[0] : inscricoes,
      endereco: reportConfig.endereco,
      formato: reportConfig.formatoRelatorio,
      nomeRelatorioOriginal: reportConfig.nomeRelatorio
    };
  }
}
