import { Injectable, NotFoundException } from "@nestjs/common";
import { EmailTemplateRenderResult } from "@fiscal/shared";
import { PrismaService } from "../prisma/prisma.service";
import { maskDocument } from "../clients/client-validation.util";
import type { TaxEmailPayload } from "./email-tax.types";

const OPERATION_EMAIL_TEMPLATE_KEY = "municipal_debts_found";
const DEFAULT_OPERATION_TEMPLATE_NAME = "Template padrao backend";
const DEFAULT_OPERATION_TEMPLATE_SUBJECT = "Taxas municipais disponiveis - {{cidade}}";
const DEFAULT_OPERATION_TEMPLATE_GREETING = "Ola, {{cliente}}.";
const SUPPORT_WHATSAPP_URL = "https://wa.me/556295126250?text=Ol%C3%A1%2C%20tenho%20d%C3%BAvidas%20sobre%20as%20taxas%20municipais%20encontradas.";
const DEFAULT_OPERATION_TEMPLATE_BODY = [
  "Identificamos taxas municipais vinculadas ao seu cadastro junto à Prefeitura de {{cidade}}.",
  "",
  "Dados da consulta:",
  "",
  "Cliente: {{cliente}}",
  "Inscricao/Cadastro: {{inscricaoMunicipal}}",
  "Quantidade de guia(s): {{quantidadeGuias}}",
  "Valor total encontrado: {{valorTotal}}",
  "",
  "As guia(s) encontradas estao anexadas a este e-mail para conferencia.",
  "",
  "Essas taxas podem estar relacionadas a debitos, tributos, servicos municipais ou outras pendencias registradas no cadastro consultado. Recomendamos que voce confira as informacoes da guia, como valor, vencimento, inscricao/cadastro e dados do contribuinte antes de realizar qualquer pagamento.",
  "",
  "Caso tenha duvidas ou queira entender melhor as taxas encontradas, entre em contato com nosso suporte pelo WhatsApp:",
  SUPPORT_WHATSAPP_URL
].join("\n");
const DEFAULT_OPERATION_TEMPLATE_SIGNATURE = "Atenciosamente,\nEquipe ImobiTech";
const OPERATION_EMAIL_TEMPLATE_VARIABLES = [
  { key: "cidade", aliases: ["1"], description: "Cidade/prefeitura do envio" },
  { key: "cliente", aliases: ["2"], description: "Nome principal do cliente" },
  { key: "razaoSocial", aliases: ["3"], description: "Razao social ou nome completo" },
  { key: "inscricaoMunicipal", aliases: ["4"], description: "Inscricao municipal ou identificador do provider" },
  { key: "valorTotal", aliases: ["5"], description: "Valor total das guias/debitos" },
  { key: "dataEnvio", aliases: ["6"], description: "Data/hora da renderizacao" },
  { key: "quantidadeGuias", aliases: ["7"], description: "Quantidade de guias anexadas" },
  { key: "linkGuia", aliases: ["8"], description: "Primeiro link seguro de download da guia" },
  { key: "linksGuias", aliases: ["9"], description: "Lista de links seguros de download" },
  { key: "quantidadeAnexos", aliases: ["10"], description: "Quantidade de arquivos vinculados" }
] as const;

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

    const payload = await this.buildPayloadFromDatabase(input);
    return this.renderMunicipalDebtsFoundFromPayload({
      templateKey: input.templateKey,
      payload,
      testModeEnabled: this.isTestModeEnabled()
    });
  }

  async renderMunicipalDebtsFound(input: {
    clientId: string;
    consultationId: string;
    templateKey: string;
    tenantId: string;
    workspaceId: string;
  }): Promise<EmailTemplateRenderResult> {
    const payload = await this.buildPayloadFromDatabase(input);
    return this.renderMunicipalDebtsFoundFromPayload({
      templateKey: input.templateKey,
      payload,
      testModeEnabled: this.isTestModeEnabled()
    });
  }

  async renderOperationTemplateFromPayload(input: {
    templateKey: string;
    tenantId: string;
    workspaceId: string;
    payload: TaxEmailPayload;
    testModeEnabled: boolean;
  }): Promise<EmailTemplateRenderResult> {
    const templateSelection = await this.resolveOperationTemplate({
      tenantId: input.tenantId,
      workspaceId: input.workspaceId
    });
    if (templateSelection.mode === "backend-default") {
      return this.renderBackendDefaultOperationTemplateFromPayload(input);
    }

    const variables = this.buildOperationVariables(input.payload);
    const rendered = this.renderStoredTemplate(
      {
        templateKey: input.templateKey,
        template: templateSelection.template
      },
      variables
    );

    return {
      templateKey: input.templateKey,
      subject: rendered.subject,
      bodyText: this.appendSecureLinkBlockIfNeeded(rendered.bodyText, input.payload),
      bodyHtml: this.appendSecureLinkBlockIfNeeded(rendered.bodyHtml ?? "", input.payload, true),
      metadata: {
        ...rendered.metadata,
        templateMode: templateSelection.mode,
        customTemplateEnabled: templateSelection.customTemplateEnabled,
        debtsCount: input.payload.debts.length,
        totalAmount: input.payload.totalAmount,
        attachmentsCount: input.payload.attachments.length,
        attachmentDeliveryMode: input.payload.attachmentDeliveryMode ?? "unavailable",
        attachmentDeliveryValidated: input.payload.attachmentDeliveryValidated ?? false,
        testModeEnabled: input.testModeEnabled
      }
    };
  }

  renderBackendDefaultOperationTemplateFromPayload(input: {
    templateKey: string;
    payload: TaxEmailPayload;
    testModeEnabled: boolean;
  }): EmailTemplateRenderResult {
    const variables = this.buildOperationVariables(input.payload);
    const bodyText = this.buildBackendDefaultOperationBodyText(variables);
    const bodyHtml = this.buildBackendDefaultOperationBodyHtml(variables);

    return {
      templateKey: input.templateKey,
      subject: this.replacePlaceholders(DEFAULT_OPERATION_TEMPLATE_SUBJECT, this.expandVariables(variables)),
      bodyText: this.appendSecureLinkBlockIfNeeded(bodyText, input.payload),
      bodyHtml: this.appendSecureLinkBlockIfNeeded(bodyHtml, input.payload, true),
      metadata: {
        unresolvedPlaceholders: [],
        templateMode: "backend-default",
        customTemplateEnabled: this.isCustomTemplateEnabled(),
        debtsCount: input.payload.debts.length,
        totalAmount: input.payload.totalAmount,
        attachmentsCount: input.payload.attachments.length,
        attachmentDeliveryMode: input.payload.attachmentDeliveryMode ?? "unavailable",
        attachmentDeliveryValidated: input.payload.attachmentDeliveryValidated ?? false,
        testModeEnabled: input.testModeEnabled
      }
    };
  }

  renderMunicipalDebtsFoundFromPayload(input: {
    templateKey: string;
    payload: TaxEmailPayload;
    testModeEnabled: boolean;
    missingPdfMessage?: boolean;
  }): EmailTemplateRenderResult {
    if (input.templateKey !== "municipal_debts_found") {
      throw new NotFoundException("Template de email nao encontrado");
    }

    const payload = input.payload;
    const subject = `Taxas municipais encontradas - ${payload.municipalityName} - ${payload.taxpayerName ?? "Contribuinte"}`;
    const generatedAt = this.formatDateTime(new Date(payload.generatedAt));
    const attachmentCount = payload.attachments.length;
    const secureLinks = payload.attachments
      .map((attachment) => attachment.downloadUrl?.trim() ?? "")
      .filter(Boolean);
    const rowsText = payload.debts.map((debt) =>
      [
        debt.debtType ?? "-",
        debt.year ?? "-",
        debt.installment ?? "-",
        debt.dueDate ?? "-",
        this.formatCurrency(debt.amount),
        debt.municipalIdentifier ?? debt.reference ?? "-"
      ].join(" | ")
    );

    const bodyText = [
      "Ola,",
      "",
      "Identificamos taxas municipais em aberto vinculadas ao cadastro abaixo:",
      "",
      `Municipio: ${payload.municipalityName}`,
      `Contribuinte: ${payload.taxpayerName ?? "-"}`,
      `Documento: ${payload.documentMasked ?? "-"}`,
      `Data da consulta: ${generatedAt}`,
      "",
      "Resumo:",
      `Quantidade de taxas: ${payload.debts.length}`,
      `Valor total: ${this.formatCurrency(payload.totalAmount)}`,
      `Guias em anexo: ${attachmentCount}`,
      "",
      "Detalhamento:",
      "Receita/Tipo | Exercicio | Parcela | Vencimento | Valor | Identificador",
      ...rowsText,
      "",
      attachmentCount
        ? "As guias disponiveis seguem anexadas em PDF."
        : "Algumas taxas foram encontradas, mas nao tiveram guia PDF disponivel nesta execucao. Verifique o painel operacional antes de encaminhar ao cliente.",
      ...(secureLinks.length
        ? [
            "",
            "Voce pode baixar sua guia pelo link seguro abaixo:",
            ...secureLinks.map((url, index) => `${index + 1}. ${url}`)
          ]
        : []),
      ...(input.testModeEnabled
        ? [
            "",
            "E-mail enviado em modo teste. Destinatario original preservado apenas nos metadados internos."
          ]
        : [])
    ].join("\n");

    const debtRowsHtml = payload.debts.map((debt) => `
      <tr>
        <td>${escapeHtml(debt.debtType ?? "-")}</td>
        <td>${escapeHtml(String(debt.year ?? "-"))}</td>
        <td>${escapeHtml(String(debt.installment ?? "-"))}</td>
        <td>${escapeHtml(debt.dueDate ?? "-")}</td>
        <td>${escapeHtml(this.formatCurrency(debt.amount))}</td>
        <td>${escapeHtml(debt.municipalIdentifier ?? debt.reference ?? "-")}</td>
      </tr>
    `).join("");

    const bodyHtml = `
      <div style="font-family:Arial,Helvetica,sans-serif;color:#17212b;line-height:1.5">
        <h1 style="margin-bottom:16px;font-size:24px">Taxas municipais em aberto</h1>
        <p>Ola,</p>
        <p>Identificamos taxas municipais em aberto vinculadas ao cadastro abaixo:</p>
        <table cellpadding="6" cellspacing="0" style="border-collapse:collapse;margin:16px 0;width:100%;max-width:760px">
          <tbody>
            <tr><td><strong>Municipio</strong></td><td>${escapeHtml(payload.municipalityName)}</td></tr>
            <tr><td><strong>Contribuinte</strong></td><td>${escapeHtml(payload.taxpayerName ?? "-")}</td></tr>
            <tr><td><strong>Documento</strong></td><td>${escapeHtml(payload.documentMasked ?? "-")}</td></tr>
            <tr><td><strong>Data da consulta</strong></td><td>${escapeHtml(generatedAt)}</td></tr>
          </tbody>
        </table>
        <p><strong>Resumo</strong></p>
        <ul>
          <li>Quantidade de taxas: ${payload.debts.length}</li>
          <li>Valor total: ${escapeHtml(this.formatCurrency(payload.totalAmount))}</li>
          <li>Guias em anexo: ${attachmentCount}</li>
        </ul>
        <table border="1" cellpadding="8" cellspacing="0" style="border-collapse:collapse;width:100%;margin-top:12px">
          <thead style="background:#eef3f8">
            <tr>
              <th align="left">Receita/Tipo</th>
              <th align="left">Exercicio</th>
              <th align="left">Parcela</th>
              <th align="left">Vencimento</th>
              <th align="left">Valor</th>
              <th align="left">Identificador</th>
            </tr>
          </thead>
          <tbody>
            ${debtRowsHtml}
          </tbody>
        </table>
        <p style="margin-top:16px">
          ${attachmentCount
            ? "As guias disponiveis seguem anexadas em PDF."
            : "Algumas taxas foram encontradas, mas nao tiveram guia PDF disponivel nesta execucao. Verifique o painel operacional antes de encaminhar ao cliente."}
        </p>
        ${secureLinks.length
          ? `<p><strong>Baixe sua guia pelo link seguro abaixo:</strong></p><ul>${secureLinks.map((url) => `<li><a href="${escapeHtml(url)}">${escapeHtml(url)}</a></li>`).join("")}</ul>`
          : ""}
        ${input.testModeEnabled
          ? "<p><strong>E-mail enviado em modo teste.</strong> Destinatario original preservado apenas nos metadados internos.</p>"
          : ""}
      </div>
    `.trim();

    return {
      templateKey: input.templateKey,
      subject,
      bodyText,
      bodyHtml,
      metadata: {
        consultationId: payload.consultationId,
        debtsCount: payload.debts.length,
        totalAmount: payload.totalAmount,
        attachmentsCount: attachmentCount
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
      `Vencimentos: ${dueDates.length ? dueDates.join(", ") : "nao informado"}`
    ].join("\n");

    return {
      templateKey: input.templateKey,
      subject,
      bodyText,
      bodyHtml: `<p>${escapeHtml(bodyText).replaceAll("\n", "<br/>")}</p>`,
      metadata: {
        debtsCount: context.consultation.normalizedDebts.length,
        totalAmount: total
      }
    };
  }

  async getOperationTemplate(context: { tenantId: string; workspaceId: string }) {
    const existing = await this.prisma.emailTemplate.findFirst({
      where: {
        tenantId: context.tenantId,
        workspaceId: context.workspaceId,
        key: OPERATION_EMAIL_TEMPLATE_KEY
      }
    });

    if (!existing) {
      const created = await this.prisma.emailTemplate.create({
        data: {
          tenantId: context.tenantId,
          workspaceId: context.workspaceId,
          key: OPERATION_EMAIL_TEMPLATE_KEY,
          name: DEFAULT_OPERATION_TEMPLATE_NAME,
          subject: DEFAULT_OPERATION_TEMPLATE_SUBJECT,
          greeting: DEFAULT_OPERATION_TEMPLATE_GREETING,
          body: DEFAULT_OPERATION_TEMPLATE_BODY,
          signature: DEFAULT_OPERATION_TEMPLATE_SIGNATURE,
          variables: OPERATION_EMAIL_TEMPLATE_VARIABLES as unknown as object,
          isActive: true,
          metadata: {
            format: "plain-text",
            templateMode: "backend-default"
          }
        }
      });

      return {
        ...this.mapOperationTemplate(created),
        customTemplateEnabled: this.isCustomTemplateEnabled(),
        templateMode: this.isCustomTemplateEnabled() ? "custom" : "backend-default"
      };
    }

    return {
      ...this.mapOperationTemplate(existing),
      customTemplateEnabled: this.isCustomTemplateEnabled(),
      templateMode: this.isStoredTemplateUsable(existing) && this.isCustomTemplateEnabled() ? "custom" : "backend-default"
    };
  }

  async saveOperationTemplate(
    input: {
      name: string;
      subject: string;
      greeting?: string;
      body: string;
      signature?: string;
    },
    context: { tenantId: string; workspaceId: string }
  ) {
    const name = input.name.trim();
    const subject = input.subject.trim();
    const body = input.body.trim();

    if (!name || !subject || !body) {
      throw new NotFoundException("Template customizado invalido: nome, assunto e corpo sao obrigatorios");
    }

    const existing = await this.getOperationTemplate(context);
    const saved = await this.prisma.emailTemplate.update({
      where: {
        id: existing.id
      },
      data: {
        name,
        subject,
        greeting: input.greeting?.trim() || null,
        body,
        signature: input.signature?.trim() || null,
        variables: OPERATION_EMAIL_TEMPLATE_VARIABLES as unknown as object,
        isActive: true,
        metadata: {
          format: "plain-text",
          templateMode: "custom"
        }
      }
    });

    return {
      ...this.mapOperationTemplate(saved),
      customTemplateEnabled: this.isCustomTemplateEnabled(),
      templateMode: this.isCustomTemplateEnabled() ? "custom" : "backend-default"
    };
  }

  async previewOperationTemplate(input: {
    tenantId: string;
    workspaceId: string;
    subject?: string;
    greeting?: string;
    body?: string;
    signature?: string;
    variables?: Record<string, string | number | null>;
  }) {
    const stored = await this.getOperationTemplate({
      tenantId: input.tenantId,
      workspaceId: input.workspaceId
    });
    const variables = this.mergePreviewVariables(input.variables);
    const previewTemplate = {
      ...stored,
      subject: input.subject ?? stored.subject,
      greeting: input.greeting ?? stored.greeting ?? "",
      body: input.body ?? stored.body,
      signature: input.signature ?? stored.signature ?? ""
    };
    const useCustomTemplate = this.isCustomTemplateEnabled() && this.isPreviewTemplateUsable(previewTemplate);
    const rendered = useCustomTemplate
      ? this.renderStoredTemplate(
          {
            templateKey: OPERATION_EMAIL_TEMPLATE_KEY,
            template: previewTemplate
          },
          variables
        )
      : {
          templateKey: OPERATION_EMAIL_TEMPLATE_KEY,
          subject: this.replacePlaceholders(DEFAULT_OPERATION_TEMPLATE_SUBJECT, this.expandVariables(variables)),
          bodyText: this.buildBackendDefaultOperationBodyText(variables),
          bodyHtml: this.buildBackendDefaultOperationBodyHtml(variables),
          metadata: {
            unresolvedPlaceholders: []
          }
        };

    return {
      template: previewTemplate,
      preview: {
        ...rendered,
        metadata: {
          ...rendered.metadata,
          templateMode: useCustomTemplate ? "custom" : "backend-default",
          customTemplateEnabled: this.isCustomTemplateEnabled()
        }
      },
      supportedVariables: this.listSupportedVariables()
    };
  }

  listSupportedVariables() {
    return OPERATION_EMAIL_TEMPLATE_VARIABLES.map((item) => ({
      key: item.key,
      aliases: item.aliases.map((alias) => `{{${alias}}}`),
      placeholder: `{{${item.key}}}`,
      description: item.description
    }));
  }

  private async buildPayloadFromDatabase(input: {
    clientId: string;
    consultationId: string;
    templateKey: string;
    tenantId: string;
    workspaceId: string;
  }): Promise<TaxEmailPayload> {
    const context = await this.loadTemplateContext(input);
    const debts = context.consultation.normalizedDebts.map((debt) => {
      const metadata = (debt.metadata as Record<string, unknown> | null) ?? {};
      const identifiers = (metadata.identifiers as Record<string, unknown> | undefined) ?? {};
      const raw = (metadata.raw as Record<string, unknown> | undefined) ?? {};
      return {
        providerCode: context.consultation.provider.code,
        municipalityName: context.consultation.provider.name,
        taxpayerName: context.client.name,
        documentMasked: maskDocument(context.client.document),
        registration: context.consultation.municipalRegistration,
        debtType: debt.debtType,
        year: debt.debtYear ?? undefined,
        reference: debt.debtReference,
        installment: this.normalizeInstallment(metadata.installment ?? raw.parcela),
        dueDate: debt.dueDate ? this.formatDate(debt.dueDate) : undefined,
        amount: Number(debt.totalAmount),
        municipalIdentifier: String(
          metadata.municipalKey
            ?? identifiers.duam
            ?? identifiers.id
            ?? raw.duam
            ?? debt.externalId
            ?? debt.debtReference
        ),
        raw: metadata
      };
    });

    return {
      providerCode: context.consultation.provider.code,
      municipalityName: context.consultation.provider.name,
      taxpayerName: context.client.name,
      documentMasked: maskDocument(context.client.document),
      consultationId: context.consultation.id,
      generatedAt: context.consultation.requestedAt.toISOString(),
      debts,
      totalAmount: debts.reduce((sum, debt) => sum + debt.amount, 0),
      attachments: []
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

  private isTestModeEnabled() {
    return (process.env.EMAIL_TEST_MODE ?? "true").trim().toLowerCase() === "true";
  }

  private mapOperationTemplate(template: {
    id: string;
    key: string;
    name: string;
    subject: string;
    greeting: string | null;
    body: string;
    signature: string | null;
    isActive: boolean;
    updatedAt: Date;
  }) {
    return {
      id: template.id,
      key: template.key,
      name: template.name,
      subject: template.subject,
      greeting: template.greeting,
      body: template.body,
      signature: template.signature,
      isActive: template.isActive,
      updatedAt: template.updatedAt.toISOString(),
      supportedVariables: this.listSupportedVariables()
    };
  }

  private mergePreviewVariables(variables?: Record<string, string | number | null>) {
    return {
      cidade: "Goiania",
      cliente: "Empresa Exemplo",
      razaoSocial: "Empresa Exemplo LTDA",
      inscricaoMunicipal: "1234567",
      valorTotal: this.formatCurrency(1520.32),
      dataEnvio: this.formatDateTime(new Date()),
      quantidadeGuias: "3",
      quantidadeAnexos: "3",
      linkGuia: "https://api.exemplo.com/api/v1/email-dispatches/download/token-1",
      linksGuias: [
        "1. https://api.exemplo.com/api/v1/email-dispatches/download/token-1",
        "2. https://api.exemplo.com/api/v1/email-dispatches/download/token-2"
      ].join("\n"),
      ...(variables ?? {})
    };
  }

  private async resolveOperationTemplate(context: { tenantId: string; workspaceId: string }) {
    if (!this.isCustomTemplateEnabled()) {
      return {
        template: this.getDefaultOperationTemplate(),
        mode: "backend-default",
        customTemplateEnabled: false
      };
    }

    const stored = await this.getOperationTemplate(context);
    if (!this.isPreviewTemplateUsable(stored)) {
      return {
        template: this.getDefaultOperationTemplate(),
        mode: "backend-default",
        customTemplateEnabled: true
      };
    }

    return {
      template: stored,
      mode: "custom",
      customTemplateEnabled: true
    };
  }

  private getDefaultOperationTemplate() {
    return {
      id: "backend-default",
      key: OPERATION_EMAIL_TEMPLATE_KEY,
      name: DEFAULT_OPERATION_TEMPLATE_NAME,
      subject: DEFAULT_OPERATION_TEMPLATE_SUBJECT,
      greeting: DEFAULT_OPERATION_TEMPLATE_GREETING,
      body: DEFAULT_OPERATION_TEMPLATE_BODY,
      signature: DEFAULT_OPERATION_TEMPLATE_SIGNATURE,
      isActive: true,
      updatedAt: new Date(0).toISOString(),
      supportedVariables: this.listSupportedVariables()
    };
  }

  private isCustomTemplateEnabled() {
    return (process.env.EMAIL_USE_CUSTOM_TEMPLATE ?? "false").trim().toLowerCase() === "true";
  }

  private isStoredTemplateUsable(template: {
    subject?: string | null;
    body?: string | null;
    isActive?: boolean | null;
  }) {
    if (template.isActive === false) {
      return false;
    }

    return this.isTemplateContentUsable(template.subject, template.body);
  }

  private isPreviewTemplateUsable(template: {
    subject?: string | null;
    body?: string | null;
  }) {
    return this.isTemplateContentUsable(template.subject, template.body);
  }

  private isTemplateContentUsable(subject?: string | null, body?: string | null) {
    const normalizedSubject = subject?.trim() ?? "";
    const normalizedBody = body?.trim() ?? "";
    if (!normalizedSubject || !normalizedBody) {
      return false;
    }

    const content = `${normalizedSubject}\n${normalizedBody}`.toLowerCase();
    return !content.includes("<script") && !content.includes("javascript:");
  }

  private buildOperationVariables(payload: TaxEmailPayload) {
    const now = new Date(payload.generatedAt);
    const links = payload.attachments
      .map((attachment) => attachment.downloadUrl?.trim() ?? "")
      .filter(Boolean);
    return {
      cidade: payload.municipalityName,
      cliente: payload.taxpayerName ?? "Cliente",
      razaoSocial: payload.taxpayerName ?? "Cliente",
      inscricaoMunicipal: payload.debts[0]?.registration ?? "-",
      valorTotal: this.formatCurrency(payload.totalAmount),
      dataEnvio: this.formatDateTime(now),
      quantidadeGuias: String(payload.attachments.length || payload.debts.length),
      quantidadeAnexos: String(payload.attachments.length),
      linkGuia: links[0] ?? "",
      linksGuias: links.length ? links.map((item, index) => `${index + 1}. ${item}`).join("\n") : ""
    };
  }

  private buildBackendDefaultOperationBodyText(variables: Record<string, string | number | null | undefined>) {
    const expanded = this.expandVariables(variables);
    const municipalityReference = this.buildMunicipalityReference(expanded.cidade);
    return [
      this.replacePlaceholders(DEFAULT_OPERATION_TEMPLATE_GREETING, expanded),
      "",
      `Identificamos taxas municipais vinculadas ao seu cadastro junto à ${municipalityReference}.`,
      "",
      "Dados da consulta:",
      "",
      this.replacePlaceholders("Cliente: {{cliente}}", expanded),
      this.replacePlaceholders("Inscricao/Cadastro: {{inscricaoMunicipal}}", expanded),
      this.replacePlaceholders("Quantidade de guia(s): {{quantidadeGuias}}", expanded),
      this.replacePlaceholders("Valor total encontrado: {{valorTotal}}", expanded),
      "",
      "As guia(s) encontradas estao anexadas a este e-mail para conferencia.",
      "",
      "Essas taxas podem estar relacionadas a debitos, tributos, servicos municipais ou outras pendencias registradas no cadastro consultado. Recomendamos que voce confira as informacoes da guia, como valor, vencimento, inscricao/cadastro e dados do contribuinte antes de realizar qualquer pagamento.",
      "",
      "Caso tenha duvidas ou queira entender melhor as taxas encontradas, entre em contato com nosso suporte pelo WhatsApp:",
      SUPPORT_WHATSAPP_URL,
      "",
      DEFAULT_OPERATION_TEMPLATE_SIGNATURE
    ].join("\n");
  }

  private buildBackendDefaultOperationBodyHtml(variables: Record<string, string | number | null | undefined>) {
    const expanded = this.expandVariables(variables);
    const municipalityReference = this.buildMunicipalityReference(expanded.cidade);
    return [
      `<p>${escapeHtml(this.replacePlaceholders(DEFAULT_OPERATION_TEMPLATE_GREETING, expanded))}</p>`,
      `<p>${escapeHtml(`Identificamos taxas municipais vinculadas ao seu cadastro junto à ${municipalityReference}.`)}</p>`,
      "<p><strong>Dados da consulta:</strong></p>",
      "<ul>",
      `<li><strong>Cliente:</strong> ${escapeHtml(this.replacePlaceholders("{{cliente}}", expanded))}</li>`,
      `<li><strong>Inscricao/Cadastro:</strong> ${escapeHtml(this.replacePlaceholders("{{inscricaoMunicipal}}", expanded))}</li>`,
      `<li><strong>Quantidade de guia(s):</strong> ${escapeHtml(this.replacePlaceholders("{{quantidadeGuias}}", expanded))}</li>`,
      `<li><strong>Valor total encontrado:</strong> ${escapeHtml(this.replacePlaceholders("{{valorTotal}}", expanded))}</li>`,
      "</ul>",
      "<p>As guia(s) encontradas estao anexadas a este e-mail para conferencia.</p>",
      "<p>Essas taxas podem estar relacionadas a debitos, tributos, servicos municipais ou outras pendencias registradas no cadastro consultado. Recomendamos que voce confira as informacoes da guia, como valor, vencimento, inscricao/cadastro e dados do contribuinte antes de realizar qualquer pagamento.</p>",
      "<p>Caso tenha duvidas ou queira entender melhor as taxas encontradas, entre em contato com nosso suporte pelo WhatsApp:</p>",
      `<p><a href="${SUPPORT_WHATSAPP_URL}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:10px 16px;background:#128c7e;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600">Falar com o suporte no WhatsApp</a></p>`,
      "<p>Atenciosamente,<br/>Equipe ImobiTech</p>"
    ].join("");
  }

  private appendSecureLinkBlockIfNeeded(body: string, payload: TaxEmailPayload, html = false) {
    const secureLinks = payload.attachments
      .map((attachment) => attachment.downloadUrl?.trim() ?? "")
      .filter(Boolean);

    if (payload.attachmentDeliveryMode !== "secure-link" || !secureLinks.length) {
      return body;
    }

    if (secureLinks.some((url) => body.includes(url))) {
      return body;
    }

    if (html) {
      return `${body}<br/><br/><strong>Acesse sua guia pelo link seguro abaixo:</strong><br/>${secureLinks.map((url) => `<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>`).join("<br/>")}`;
    }

    return `${body}\n\nAcesse sua guia pelo link seguro abaixo:\n${secureLinks.map((url, index) => `${index + 1}. ${url}`).join("\n")}`;
  }

  private buildMunicipalityReference(city: string | undefined) {
    const normalized = (city ?? "").trim();
    if (!normalized) {
      return "Prefeitura consultada";
    }

    return /^prefeitura de /i.test(normalized) ? normalized : `Prefeitura de ${normalized}`;
  }

  private renderStoredTemplate(
    input: {
      templateKey: string;
      template: {
        subject: string;
        greeting?: string | null;
        body: string;
        signature?: string | null;
      };
    },
    rawVariables: Record<string, string | number | null | undefined>
  ) {
    const variables = this.expandVariables(rawVariables);
    const subject = this.replacePlaceholders(input.template.subject, variables);
    const parts = [input.template.greeting ?? "", input.template.body, input.template.signature ?? ""]
      .map((item) => item.trim())
      .filter(Boolean);
    const bodyText = this.replacePlaceholders(parts.join("\n\n"), variables);
    const unresolved = [...new Set([
      ...this.collectPlaceholders(subject),
      ...this.collectPlaceholders(bodyText)
    ])];

    return {
      templateKey: input.templateKey,
      subject,
      bodyText,
      bodyHtml: `<p>${escapeHtml(bodyText).replaceAll("\n", "<br/>")}</p>`,
      metadata: {
        unresolvedPlaceholders: unresolved
      }
    };
  }

  private expandVariables(rawVariables: Record<string, string | number | null | undefined>) {
    const variables = Object.create(null) as Record<string, string>;
    for (const [key, value] of Object.entries(rawVariables)) {
      if (value === null || value === undefined) {
        continue;
      }
      variables[key] = String(value);
    }
    for (const item of OPERATION_EMAIL_TEMPLATE_VARIABLES) {
      const value = variables[item.key];
      if (!value) {
        continue;
      }
      for (const alias of item.aliases) {
        variables[alias] = value;
      }
    }
    return variables;
  }

  private replacePlaceholders(template: string, variables: Record<string, string>) {
    return template.replace(/\{\{\s*([^}\s]+)\s*\}\}/g, (match, key) =>
      Object.prototype.hasOwnProperty.call(variables, key) ? variables[key] : match
    );
  }

  private collectPlaceholders(template: string) {
    const matches = template.match(/\{\{\s*([^}\s]+)\s*\}\}/g) ?? [];
    return matches.map((match) => match.trim());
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

  private normalizeInstallment(value: unknown) {
    if (typeof value === "string" || typeof value === "number") {
      return value;
    }

    return undefined;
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
