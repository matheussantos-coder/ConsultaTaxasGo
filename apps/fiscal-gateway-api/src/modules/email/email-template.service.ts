import { Injectable, NotFoundException } from "@nestjs/common";
import { EmailTemplateRenderResult } from "@fiscal/shared";
import { PrismaService } from "../prisma/prisma.service";
import { maskDocument } from "../clients/client-validation.util";

@Injectable()
export class EmailTemplateService {
  constructor(private readonly prisma: PrismaService) {}

  async render(input: {
    clientId: string;
    consultationId: string;
    templateKey: string;
    tenantId: string;
    workspaceId: string;
  }): Promise<EmailTemplateRenderResult> {
    if (input.templateKey === "municipal_debts_test_batch") {
      return this.renderMunicipalDebtsTestBatch(input);
    }

    return this.renderMunicipalDebtsFound(input);
  }

  async renderMunicipalDebtsFound(input: {
    clientId: string;
    consultationId: string;
    templateKey: string;
    tenantId: string;
    workspaceId: string;
  }): Promise<EmailTemplateRenderResult> {
    if (input.templateKey !== "municipal_debts_found") {
      throw new NotFoundException("Template de email nao encontrado");
    }

    const client = await this.prisma.client.findFirst({
      where: {
        id: input.clientId,
        tenantId: input.tenantId,
        workspaceId: input.workspaceId
      }
    });

    const consultation = await this.prisma.consultation.findFirst({
      where: {
        id: input.consultationId,
        tenantId: input.tenantId,
        workspaceId: input.workspaceId
      },
      include: {
        provider: true,
        normalizedDebts: {
          orderBy: {
            dueDate: "asc"
          }
        }
      }
    });

    if (!client || !consultation) {
      throw new NotFoundException("Dados insuficientes para renderizar o template");
    }

    const total = consultation.normalizedDebts.reduce(
      (sum, debt) => sum + Number(debt.totalAmount),
      0
    );
    const dueDates = consultation.normalizedDebts
      .map((debt) => debt.dueDate)
      .filter((value): value is Date => Boolean(value))
      .map((date) => this.formatDate(date));

    const subject = `[DRY-RUN] ${consultation.provider.name} - ${consultation.normalizedDebts.length} debito(s) localizados`;
    const bodyText = [
      `Cliente: ${client.name}`,
      `Municipio/provider: ${consultation.provider.name} (${consultation.provider.code})`,
      `Documento: ${maskDocument(client.document)}`,
      `Quantidade de debitos: ${consultation.normalizedDebts.length}`,
      `Valor total: ${this.formatCurrency(total)}`,
      `Vencimentos: ${dueDates.length ? dueDates.join(", ") : "nao informado"}`,
      "",
      "Este e um dispatch de teste em modo dry-run.",
      "Nenhum email real foi enviado.",
      "Anexos permanecem condicionados ao suporte do provedor de email."
    ].join("\n");

    const bodyHtml = `
      <h1>Dry-run de debitos municipais</h1>
      <p><strong>Cliente:</strong> ${escapeHtml(client.name)}</p>
      <p><strong>Municipio/provider:</strong> ${escapeHtml(consultation.provider.name)} (${escapeHtml(consultation.provider.code)})</p>
      <p><strong>Documento:</strong> ${escapeHtml(maskDocument(client.document))}</p>
      <p><strong>Quantidade de debitos:</strong> ${consultation.normalizedDebts.length}</p>
      <p><strong>Valor total:</strong> ${escapeHtml(this.formatCurrency(total))}</p>
      <p><strong>Vencimentos:</strong> ${escapeHtml(dueDates.length ? dueDates.join(", ") : "nao informado")}</p>
      <p><strong>Aviso:</strong> este email esta em modo dry-run e nao foi enviado.</p>
      <p><strong>Anexos:</strong> o envio real depende da confirmacao de suporte do provedor de email.</p>
    `.trim();

    return {
      templateKey: input.templateKey,
      subject,
      bodyText,
      bodyHtml,
      metadata: {
        debtsCount: consultation.normalizedDebts.length,
        totalAmount: total
      }
    };
  }

  async renderMunicipalDebtsTestBatch(input: {
    clientId: string;
    consultationId: string;
    templateKey: string;
    tenantId: string;
    workspaceId: string;
  }): Promise<EmailTemplateRenderResult> {
    if (input.templateKey !== "municipal_debts_test_batch") {
      throw new NotFoundException("Template de email nao encontrado");
    }

    const context = await this.loadTemplateContext(input);
    const total = context.consultation.normalizedDebts.reduce(
      (sum, debt) => sum + Number(debt.totalAmount),
      0
    );
    const debtRows = context.consultation.normalizedDebts.map((debt) => {
      const dueDate = debt.dueDate ? this.formatDate(debt.dueDate) : "nao informado";
      const debtMetadata = (debt.metadata as Record<string, unknown> | null) ?? {};
      const guideStatus = String(debtMetadata.guideStatus ?? debtMetadata.artifactStatus ?? "GUIDE_NOT_AVAILABLE");
      const duam = String(
        debtMetadata.municipalKey
          ?? (debtMetadata.identifiers as Record<string, unknown> | undefined)?.duam
          ?? (debtMetadata.raw as Record<string, unknown> | undefined)?.duam
          ?? debt.debtReference
      );

      return {
        description: debt.debtType,
        reference: debt.debtReference,
        dueDate,
        total: this.formatCurrency(Number(debt.totalAmount)),
        duam,
        guideStatus
      };
    });

    const fileRows = context.consultation.evidences
      .filter((evidence) => evidence.evidenceType === "PDF_CAPTURED" || evidence.evidenceType === "HTML_DUAM_CAPTURED")
      .map((evidence) => {
        const metadata = (evidence.metadata as Record<string, unknown> | null) ?? {};
        const guideStatus = String(metadata.guideStatus ?? (evidence.evidenceType === "PDF_CAPTURED" ? "PDF_READY" : "HTML_READY"));
        return {
          fileName: this.fileNameFromPath(evidence.filePath),
          type: evidence.evidenceType,
          guideStatus,
          duam: String(metadata.duam ?? metadata.municipalKey ?? "-")
        };
      });

    const dueDates = context.consultation.normalizedDebts
      .map((debt) => debt.dueDate)
      .filter((value): value is Date => Boolean(value))
      .map((date) => this.formatDate(date));

    const subject = "[TESTE] Taxas municipais encontradas - Aparecida de Goiania";
    const bodyText = [
      "Envio em modo teste.",
      `Cliente: ${context.client.name}`,
      `Documento: ${maskDocument(context.client.document)}`,
      `Provider: ${context.consultation.provider.name} (${context.consultation.provider.code})`,
      `Data da consulta: ${this.formatDateTime(context.consultation.requestedAt)}`,
      `Quantidade de debitos: ${context.consultation.normalizedDebts.length}`,
      `Valor total: ${this.formatCurrency(total)}`,
      `Vencimentos: ${dueDates.length ? dueDates.join(", ") : "nao informado"}`,
      "",
      "Taxas encontradas:"
    ]
      .concat(
        debtRows.map(
          (row, index) =>
            `${index + 1}. ${row.description} | ref ${row.reference} | DUAM ${row.duam} | vencimento ${row.dueDate} | total ${row.total} | arquivo ${row.guideStatus}`
        )
      )
      .concat([
        "",
        "Arquivos disponiveis internamente:"
      ])
      .concat(
        fileRows.length
          ? fileRows.map((row) => `- ${row.fileName} | ${row.type} | DUAM ${row.duam} | ${row.guideStatus}`)
          : ["- nenhum arquivo interno vinculado para esta consulta"]
      )
      .concat([
        "",
        "Aviso: este envio foi disparado com EMAIL_TEST_MODE ativo.",
        "Nenhum cliente real recebeu este email.",
        "Os arquivos seguem apenas vinculados internamente; anexos reais continuam desabilitados na Locaweb REST."
      ])
      .join("\n");

    const debtTableHtml = debtRows.length
      ? `
        <table border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse;width:100%;margin-top:12px">
          <thead>
            <tr>
              <th align="left">Taxa</th>
              <th align="left">Referencia</th>
              <th align="left">DUAM</th>
              <th align="left">Vencimento</th>
              <th align="left">Total</th>
              <th align="left">Arquivo</th>
            </tr>
          </thead>
          <tbody>
            ${debtRows
              .map(
                (row) => `
                  <tr>
                    <td>${escapeHtml(row.description)}</td>
                    <td>${escapeHtml(row.reference)}</td>
                    <td>${escapeHtml(row.duam)}</td>
                    <td>${escapeHtml(row.dueDate)}</td>
                    <td>${escapeHtml(row.total)}</td>
                    <td>${escapeHtml(row.guideStatus)}</td>
                  </tr>
                `
              )
              .join("")}
          </tbody>
        </table>
      `
      : "<p>Nenhuma taxa encontrada.</p>";

    const fileListHtml = fileRows.length
      ? `<ul>${fileRows
          .map(
            (row) =>
              `<li>${escapeHtml(row.fileName)} - ${escapeHtml(row.type)} - DUAM ${escapeHtml(row.duam)} - ${escapeHtml(row.guideStatus)}</li>`
          )
          .join("")}</ul>`
      : "<p>Nenhum arquivo interno vinculado para esta consulta.</p>";

    const bodyHtml = `
      <h1>Teste controlado de taxas municipais</h1>
      <p><strong>Cliente:</strong> ${escapeHtml(context.client.name)}</p>
      <p><strong>Documento:</strong> ${escapeHtml(maskDocument(context.client.document))}</p>
      <p><strong>Provider:</strong> ${escapeHtml(context.consultation.provider.name)} (${escapeHtml(context.consultation.provider.code)})</p>
      <p><strong>Data da consulta:</strong> ${escapeHtml(this.formatDateTime(context.consultation.requestedAt))}</p>
      <p><strong>Quantidade de debitos:</strong> ${context.consultation.normalizedDebts.length}</p>
      <p><strong>Valor total:</strong> ${escapeHtml(this.formatCurrency(total))}</p>
      <p><strong>Vencimentos:</strong> ${escapeHtml(dueDates.length ? dueDates.join(", ") : "nao informado")}</p>
      ${debtTableHtml}
      <h2>Arquivos gerados</h2>
      ${fileListHtml}
      <p><strong>Aviso:</strong> envio em modo teste. Nenhum cliente real recebeu este email.</p>
      <p><strong>Anexos:</strong> os arquivos permanecem apenas vinculados internamente.</p>
    `.trim();

    return {
      templateKey: input.templateKey,
      subject,
      bodyText,
      bodyHtml,
      metadata: {
        debtsCount: context.consultation.normalizedDebts.length,
        totalAmount: total,
        filesCount: fileRows.length
      }
    };
  }

  private async loadTemplateContext(input: {
    clientId: string;
    consultationId: string;
    templateKey: string;
    tenantId: string;
    workspaceId: string;
  }) {
    const client = await this.prisma.client.findFirst({
      where: {
        id: input.clientId,
        tenantId: input.tenantId,
        workspaceId: input.workspaceId
      }
    });

    const consultation = await this.prisma.consultation.findFirst({
      where: {
        id: input.consultationId,
        tenantId: input.tenantId,
        workspaceId: input.workspaceId
      },
      include: {
        provider: true,
        normalizedDebts: {
          orderBy: {
            dueDate: "asc"
          }
        },
        evidences: {
          orderBy: {
            createdAt: "asc"
          }
        }
      }
    });

    if (!client || !consultation) {
      throw new NotFoundException("Dados insuficientes para renderizar o template");
    }

    return {
      client,
      consultation
    };
  }

  private formatCurrency(value: number) {
    return new Intl.NumberFormat("pt-BR", {
      style: "currency",
      currency: "BRL"
    }).format(value);
  }

  private formatDate(value: Date) {
    return new Intl.DateTimeFormat("pt-BR", {
      timeZone: "America/Sao_Paulo"
    }).format(value);
  }

  private formatDateTime(value: Date) {
    return new Intl.DateTimeFormat("pt-BR", {
      dateStyle: "short",
      timeStyle: "short",
      timeZone: "America/Sao_Paulo"
    }).format(value);
  }

  private fileNameFromPath(filePath: string) {
    return filePath.replaceAll("\\", "/").split("/").pop() ?? filePath;
  }
}

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#39;");
}
