import { readFile } from "fs/promises";
import path from "path";
import { Inject, Injectable, Optional } from "@nestjs/common";
import {
  CONSULTATION_EVIDENCE_TYPES,
  MunicipalProvider,
  PDF_INTERCEPTION_STATUSES,
  PROTOCOL_STEP_KINDS,
  PROVIDER_RUNTIME_TOKEN,
  ProviderExecutionContext,
  ProviderExecutionPayload,
  ProviderRuntimeBridge
} from "@fiscal/shared";
import { AparecidaDebtMapper } from "./aparecida-debt.mapper";
import { AparecidaDebtService } from "./aparecida-debt.service";
import { AparecidaGuideService } from "./aparecida-guide.service";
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
    private readonly debtMapper: AparecidaDebtMapper,
    @Optional()
    private readonly guideService?: AparecidaGuideService,
    @Optional()
    @Inject(PROVIDER_RUNTIME_TOKEN)
    private readonly runtime?: ProviderRuntimeBridge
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
    const executionContext = this.toExecutionContext(payload);
    const guideArtifacts = mapped.debts.length
      ? await this.captureGuides(executionContext, payload.municipalRegistration, mapped.debts)
      : [];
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
        },
        guideCaptureSummary: {
          attempted: guideArtifacts.filter((item) => item.attempted).length,
          pdfCaptured: guideArtifacts.filter((item) => item.status === "PDF_CAPTURED").length,
          htmlCaptured: guideArtifacts.filter((item) => item.status === "HTML_CAPTURED").length,
          failed: guideArtifacts.filter((item) => item.status === "FAILED").length
        },
        guideArtifacts
      },
      partial: false
    };
  }

  private async captureGuides(
    context: ProviderExecutionContext,
    document: string,
    debts: AparecidaProviderExecutionResult["responsePayload"]["debts"]
  ) {
    if (!this.runtime || !this.guideService) {
      return debts.map((debt) => ({
        duam: debt.municipalKey ?? null,
        installment: debt.installment ?? 0,
        attempted: false,
        status: "GUIDE_CAPTURE_SKIPPED",
        reason: "RUNTIME_OR_GUIDE_SERVICE_UNAVAILABLE"
      }));
    }

    const seenKeys = new Set<string>();
    const summaries: Array<Record<string, unknown>> = [];

    for (const debt of debts) {
      const duam = Number(String(debt.municipalKey ?? "").replace(/\D/g, ""));
      const installment = Number(debt.installment ?? 0) || 0;
      const key = `${duam}:${installment}`;

      if (!duam || seenKeys.has(key)) {
        summaries.push({
          duam: Number.isFinite(duam) ? duam : null,
          installment,
          attempted: false,
          status: "SKIPPED",
          reason: !duam ? "MISSING_DUAM" : "DUPLICATED_DUAM_INSTALLMENT"
        });
        continue;
      }

      seenKeys.add(key);

      try {
        const guideResult = await this.resolveGuideArtifact(document, duam, installment, debt.dueDate);
        const persisted = await this.persistGuideResult(context, debt, guideResult, {
          duam,
          installment
        });

        summaries.push({
          duam,
          installment,
          attempted: true,
          status: persisted.status,
          pdfPath: guideResult.pdfPath ?? null,
          htmlPath: guideResult.htmlPath ?? null,
          jasperUrl: guideResult.jasperUrl ?? null,
          source: persisted.source
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        const failureCategory = this.classifyGuideFailureReason(reason, debt);

        await this.runtime.emitEvent(context, {
          type: "PORTAL_UNAVAILABLE",
          level: "WARN",
          message: "Aparecida guide capture failed for debt",
          metadata: {
            duam,
            installment,
            reason
          }
        });

        summaries.push({
          duam,
          installment,
          attempted: true,
          status: "FAILED",
          reason,
          failureCategory
        });
      }
    }

    return summaries;
  }

  private async resolveGuideArtifact(
    document: string,
    duam: number,
    installment: number,
    paymentDate?: string
  ) {
    const reused = await this.findExistingGuideArtifact(document, duam);
    if (reused) {
      return reused;
    }

    return this.guideService!.generateGuide({
      document,
      duam,
      parcela: installment,
      paymentDate,
      headless: true
    });
  }

  private async persistGuideResult(
    context: ProviderExecutionContext,
    debt: AparecidaProviderExecutionResult["responsePayload"]["debts"][number],
    guideResult: {
      duam?: number;
      parcela?: number;
      paymentDate?: string;
      pdfPath?: string;
      htmlPath?: string;
      jasperUrl?: string;
      format?: string;
      metadata?: Record<string, unknown>;
    },
    input: {
      duam: number;
      installment: number;
    }
  ) {
    const metadata = {
      providerCode: "aparecida",
      duam: input.duam,
      installment: input.installment,
      debtType: debt.type,
      debtYear: debt.year,
      debtDueDate: debt.dueDate ?? null,
      municipalKey: debt.municipalKey ?? null,
      paymentDate: guideResult.paymentDate ?? debt.dueDate ?? null,
      jasperUrl: guideResult.jasperUrl ?? null,
      guideFormat: guideResult.format ?? null,
      guideMetadata: guideResult.metadata ?? {}
    };

    if (guideResult.htmlPath) {
      const html = await readFile(guideResult.htmlPath, "utf8");
      await this.runtime!.persistEvidence(context, {
        evidenceType: CONSULTATION_EVIDENCE_TYPES.HTML_DUAM_CAPTURED,
        fileName: `aparecida-${input.duam}.html`,
        content: html,
        mimeType: "text/html",
        metadata
      });
    }

    if (guideResult.pdfPath) {
      const pdfBuffer = await readFile(guideResult.pdfPath);
      if (this.isPdfBuffer(pdfBuffer)) {
        await this.runtime!.persistEvidence(context, {
          evidenceType: CONSULTATION_EVIDENCE_TYPES.PDF_CAPTURED,
          fileName: `aparecida-${input.duam}.pdf`,
          content: pdfBuffer,
          mimeType: "application/pdf",
          metadata
        });

        await this.runtime!.persistPdfInterception(context, {
          requestUrl: guideResult.jasperUrl ?? `storage:${path.resolve(guideResult.pdfPath)}`,
          requestMethod: "GET",
          responseStatus: 200,
          contentType: "application/pdf",
          contentLength: pdfBuffer.byteLength,
          fileName: `aparecida-${input.duam}.pdf`,
          finalUrl: guideResult.jasperUrl ?? null,
          status: PDF_INTERCEPTION_STATUSES.SAVED,
          metadata
        });

        await this.runtime!.persistProtocolStep(context, {
          stepKey: "aparecida-duam-guide-captured",
          stepKind: PROTOCOL_STEP_KINDS.EMISSION,
          sequence: input.installment + 1,
          requestUrl: guideResult.jasperUrl ?? `storage:${path.resolve(guideResult.pdfPath)}`,
          requestMethod: "GET",
          responseStatus: 200,
          responseHeaders: {
            contentType: "application/pdf"
          },
          metadata
        });

        return {
          status: "PDF_CAPTURED",
          source: guideResult.metadata?.reusedArtifact ? "storage-reuse" : "guide-service"
        };
      }
    }

    return {
      status: guideResult.htmlPath ? "HTML_CAPTURED" : "GUIDE_NOT_AVAILABLE",
      source: guideResult.metadata?.reusedArtifact ? "storage-reuse" : "guide-service"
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

  private toExecutionContext(payload: ProviderExecutionPayload): ProviderExecutionContext {
    return {
      consultationId: payload.consultationId,
      tenantId: payload.tenantId,
      workspaceId: payload.workspaceId,
      providerId: payload.providerId,
      providerCode: payload.providerCode,
      municipalRegistration: payload.municipalRegistration,
      correlationId: payload.correlationId,
      retryCount: payload.retryCount
    };
  }

  private async findExistingGuideArtifact(document: string, duam: number) {
    const fs = await import("fs/promises");
    const root = path.resolve(
      process.cwd(),
      "storage",
      "guides",
      "aparecida"
    );
    const token = this.maskDocumentForPath(document);
    const dateFolders = await fs.readdir(root, { withFileTypes: true }).catch(() => []);

    const sortedFolders = dateFolders
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
      .reverse();

    for (const dateFolder of sortedFolders) {
      const guideDir = path.join(root, dateFolder, token, String(duam));
      const pdfPath = path.join(guideDir, "duam.pdf");
      const htmlPath = path.join(guideDir, "jasper-response.html");
      const metadataPath = path.join(guideDir, "guide-result.json");
      const hasPdf = await fs.access(pdfPath).then(() => true).catch(() => false);
      const hasHtml = await fs.access(htmlPath).then(() => true).catch(() => false);

      if (!hasPdf && !hasHtml) {
        continue;
      }

      const rawGuideResult = await fs.readFile(metadataPath, "utf8")
        .then((value) => JSON.parse(value) as {
          parcela?: number | string;
          paymentDate?: string;
          jasperUrl?: string;
          format?: string;
          metadata?: Record<string, unknown>;
        })
        .catch(() => ({
          parcela: undefined,
          paymentDate: undefined,
          jasperUrl: undefined,
          format: undefined,
          metadata: undefined
        }));

      return {
        duam,
        parcela: Number(rawGuideResult.parcela ?? 0) || 0,
        paymentDate: typeof rawGuideResult.paymentDate === "string" ? rawGuideResult.paymentDate : undefined,
        pdfPath: hasPdf ? pdfPath : undefined,
        htmlPath: hasHtml ? htmlPath : undefined,
        jasperUrl: typeof rawGuideResult.jasperUrl === "string" ? rawGuideResult.jasperUrl : undefined,
        format: typeof rawGuideResult.format === "string" ? rawGuideResult.format : undefined,
        metadata: {
          ...((rawGuideResult.metadata as Record<string, unknown> | undefined) ?? {}),
          reusedArtifact: true
        }
      };
    }

    return null;
  }

  private maskDocumentForPath(document: string) {
    const digits = document.replace(/\D/g, "");

    if (digits.length === 14) {
      return `${digits.slice(0, 2)}.xxx.xxx_xxxx-${digits.slice(-2)}`;
    }

    if (digits.length === 11) {
      return `${digits.slice(0, 3)}.xxx.xxx-${digits.slice(-2)}`;
    }

    return digits;
  }

  private isPdfBuffer(buffer: Buffer) {
    return buffer.subarray(0, 4).toString("utf8") === "%PDF";
  }

  private classifyGuideFailureReason(
    reason: string,
    debt: AparecidaProviderExecutionResult["responsePayload"]["debts"][number]
  ) {
    const normalized = reason.toLowerCase();

    if (normalized.includes("fetch failed")) {
      return "APARECIDA_JASPER_FETCH_FAILED";
    }

    if (normalized.includes("timeout")) {
      return debt.installment && Number(debt.installment) > 0
        ? "APARECIDA_MULTIPLE_DEBTS_PDF_NOT_CAPTURED"
        : "APARECIDA_TIMEOUT";
    }

    if (normalized.includes("session") || normalized.includes("jsessionid") || normalized.includes("token")) {
      return "APARECIDA_SESSION_EXPIRED";
    }

    if (normalized.includes("429") || normalized.includes("rate")) {
      return "APARECIDA_PROVIDER_RATE_LIMIT";
    }

    if (normalized.includes("duam")) {
      return "APARECIDA_DUAM_EMISSION_FAILED";
    }

    return "APARECIDA_UNKNOWN_PDF_CAPTURE_FAILURE";
  }
}
