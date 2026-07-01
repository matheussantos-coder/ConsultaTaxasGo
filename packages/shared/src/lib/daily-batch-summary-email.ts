export type DailyBatchSummaryItem = {
  clientName: string;
  provider: string;
  city: string | null;
  municipalRegistrationMasked: string;
  status: string;
  consultationId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  manualReviewRequired: boolean;
  debtsCount: number;
  pdfEmitted: boolean;
};

export type DailyBatchSummaryInput = {
  batchId: string;
  scheduledFor: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  status: string;
  totalItems: number;
  successCount: number;
  failedCount: number;
  timeoutCount: number;
  manualReviewCount: number;
  skippedCount: number;
  pendingCount: number;
  items: DailyBatchSummaryItem[];
  homologation?: boolean;
};

export type NormalizedDailyBatchError = {
  code: string;
  stage: string;
  message: string;
  recommendedAction: string;
};

export type DailyBatchSummaryRender = {
  subject: string;
  bodyText: string;
  bodyHtml: string;
  metadata: {
    successIncluded: number;
    errorsIncluded: number;
    skippedIncluded: number;
  };
};

export type DailyBatchSummaryDeliveryResult = {
  status: "DRY_RUN" | "SENT";
  providerCalled: boolean;
  providerName: string;
  providerMessageId: string | null;
  providerHttpStatus: number | null;
  sentAt: Date | null;
};

const ERROR_CATALOG: Record<string, Omit<NormalizedDailyBatchError, "code">> = {
  GOIANIA_DEBT_DETAIL_RESPONSE_TIMEOUT: {
    stage: "detalhamento dos débitos",
    message: "O portal de Goiânia demorou demais para responder. A consulta não foi concluída automaticamente.",
    recommendedAction: "reprocessar manualmente pelo painel mais tarde"
  },
  CAPTCHA_TIMEOUT: {
    stage: "captcha",
    message: "O captcha não foi resolvido dentro do prazo.",
    recommendedAction: "revisar o captcha e reprocessar manualmente pelo painel"
  },
  PROVIDER_UNAVAILABLE: {
    stage: "acesso ao portal",
    message: "O portal municipal aparenta estar indisponível.",
    recommendedAction: "aguardar alguns minutos e reprocessar manualmente pelo painel"
  },
  INVALID_PROVIDER_ACCOUNT: {
    stage: "validação do cadastro municipal",
    message: "A configuração municipal do cliente está incompleta ou inválida.",
    recommendedAction: "verificar o cadastro e a inscrição municipal"
  },
  ACCOUNT_MISSING: {
    stage: "validação do cadastro municipal",
    message: "O cliente não possui uma conta municipal ativa vinculada ao lote.",
    recommendedAction: "verificar o cadastro e ativar a conta municipal"
  },
  PDF_NOT_EMITTED: {
    stage: "emissão do documento",
    message: "A consulta foi executada, mas o PDF não foi emitido.",
    recommendedAction: "reprocessar manualmente e verificar a emissão no portal"
  },
  ACTIVE_CONSULTATION_EXISTS: {
    stage: "enfileiramento",
    message: "O cliente não foi consultado neste lote porque já existe uma consulta em andamento.",
    recommendedAction: "aguardar a consulta que já está em andamento"
  },
  PROVIDER_BATCH_WAIT_TIMEOUT: {
    stage: "processamento do provider",
    message: "O lote excedeu o tempo máximo de espera pelo portal municipal.",
    recommendedAction: "verificar o portal e reprocessar manualmente pelo painel"
  },
  BATCH_INTERRUPTED: {
    stage: "execução do lote",
    message: "O lote foi interrompido antes desta consulta.",
    recommendedAction: "reprocessar manualmente pelo painel"
  },
  UNKNOWN_ERROR: {
    stage: "etapa não identificada",
    message: "Erro inesperado. Verificar detalhes técnicos no painel.",
    recommendedAction: "verificar os detalhes no painel e reprocessar manualmente"
  }
};

export function normalizeDailyBatchError(code?: string | null): NormalizedDailyBatchError {
  const normalizedCode = code?.trim().toUpperCase() || "UNKNOWN_ERROR";
  const known = ERROR_CATALOG[normalizedCode] ?? ERROR_CATALOG.UNKNOWN_ERROR;
  return { code: normalizedCode, ...known };
}

export function renderDailyBatchSummary(
  input: DailyBatchSummaryInput,
  options: { includeSuccess: boolean; includeErrors: boolean; includeSkipped: boolean }
): DailyBatchSummaryRender {
  const successes = input.items.filter((item) => item.status === "SUCCESS");
  const skipped = input.items.filter((item) => item.status === "SKIPPED" || ["PENDING", "QUEUED", "PROCESSING"].includes(item.status));
  const errors = input.items.filter((item) => !["SUCCESS", "SKIPPED", "PENDING", "QUEUED", "PROCESSING"].includes(item.status));
  const hasErrors = errors.length > 0 || input.failedCount > 0 || input.timeoutCount > 0 || input.manualReviewCount > 0;
  const isRunning = input.status === "RUNNING" || input.pendingCount > 0;
  const pdfCount = input.items.filter((item) => item.pdfEmitted).length;
  const subject = `Resumo diário de consultas municipais - ${formatDate(input.scheduledFor)}${hasErrors ? " - Atenção necessária" : ""}`;
  const environment = input.homologation ? "Homologação" : "Produção";
  const lines = [
    input.homologation ? "Ambiente de homologação - teste de recebimento do resumo diário" : "Resumo operacional do lote diário",
    "",
    "Este é o resumo das consultas municipais executadas automaticamente hoje.",
    isRunning ? "O lote ainda está em andamento. Este resumo representa uma visão parcial." : "",
    "",
    "Resumo geral",
    `- Ambiente: ${environment}`,
    `- Data do lote: ${formatDate(input.scheduledFor)}`,
    `- Horário de início: ${formatTime(input.startedAt ?? input.scheduledFor)}`,
    `- Horário de término: ${input.finishedAt ? formatTime(input.finishedAt) : "Aguardando conclusão do lote"}`,
    `- Situação geral: ${translateRunStatus(input.status)}`,
    "- Municípios consultados: Aparecida de Goiânia e Goiânia",
    `- Total de clientes: ${input.totalItems}`,
    `- Consultados com sucesso: ${input.successCount}`,
    `- Com erro: ${input.failedCount + input.timeoutCount}`,
    `- Precisam de revisão manual: ${input.manualReviewCount}`,
    `- Não consultados: ${input.skippedCount + input.pendingCount}`,
    `- PDFs emitidos: ${pdfCount}`
  ];

  if (options.includeSuccess) {
    lines.push("", "A. Consultas concluídas com sucesso");
    lines.push(...renderItems(successes, (item) => [
      itemLabel(item),
      "  Situação: Consulta realizada com sucesso.",
      `  Resultado: ${debtMessage(item.debtsCount)}`,
      `  PDF emitido: ${item.pdfEmitted ? "Sim" : "Não"}`,
      ...(item.consultationId ? [`  Referência de suporte: ${item.consultationId}`] : [])
    ]));
  }

  if (options.includeErrors) {
    lines.push("", "B. Consultas com erro ou revisão manual");
    lines.push(...renderItems(errors, (item) => {
      const error = normalizeDailyBatchError(item.errorCode);
      return [
        itemLabel(item),
        `  Situação: ${translateItemStatus(item.status)}`,
        `  Motivo: ${error.message}`,
        `  Ação recomendada: ${error.recommendedAction}`,
        `  Precisa de revisão manual: ${item.manualReviewRequired ? "Sim" : "Não"}`,
        ...(item.errorCode ? [`  Código técnico para suporte: ${error.code}`] : []),
        ...(item.consultationId ? [`  Referência de suporte: ${item.consultationId}`] : [])
      ];
    }));
  }

  if (options.includeSkipped) {
    lines.push("", "C. Clientes não consultados");
    lines.push(...renderItems(skipped, (item) => {
      const error = normalizeDailyBatchError(item.errorCode ?? (item.status === "SKIPPED" ? "ACTIVE_CONSULTATION_EXISTS" : "BATCH_INTERRUPTED"));
      return [itemLabel(item), `  Motivo: ${error.message}`];
    }));
  }

  lines.push("", "D. Resumo por município", ...renderMunicipalityText(input.items));
  lines.push("", "E. Próximas ações recomendadas", ...renderActionsText(errors, skipped));
  lines.push("", "Este e-mail foi gerado automaticamente pelo Sistema Consulta Taxas. Em caso de erro, acesse o painel operacional para reprocessar manualmente.");

  return {
    subject,
    bodyText: lines.filter((line, index, all) => line || all[index - 1]).join("\n"),
    bodyHtml: renderSummaryHtml({ input, options, successes, errors, skipped, subject, environment, isRunning, pdfCount }),
    metadata: {
      successIncluded: options.includeSuccess ? successes.length : 0,
      errorsIncluded: options.includeErrors ? errors.length : 0,
      skippedIncluded: options.includeSkipped ? skipped.length : 0
    }
  };
}

export function parseSummaryEmailRecipients(value?: string | null) {
  return [...new Set((value ?? "").split(",").map((entry) => entry.trim().toLowerCase()).filter(isEmail))];
}

export function resolveDailyBatchSummaryRecipients(env: Record<string, string | undefined>) {
  const configuredTo = parseSummaryEmailRecipients(env.DAILY_BATCH_SUMMARY_EMAIL_TO);
  const configuredCc = parseSummaryEmailRecipients(env.DAILY_BATCH_SUMMARY_EMAIL_CC);
  const testMode = readBoolean(env.EMAIL_TEST_MODE, true);
  const allowRealRecipients = readBoolean(env.EMAIL_ALLOW_REAL_RECIPIENTS, false);

  if (!configuredTo.length) throw new Error("DAILY_BATCH_SUMMARY_EMAIL_TO_NOT_CONFIGURED");

  if (testMode) {
    const testRecipient = (env.EMAIL_TEST_RECIPIENT ?? configuredTo[0])?.trim().toLowerCase();
    if (!testRecipient || !isEmail(testRecipient)) throw new Error("EMAIL_TEST_RECIPIENT_NOT_CONFIGURED");
    if (!configuredTo.includes(testRecipient)) throw new Error("EMAIL_TEST_RECIPIENT_NOT_ALLOWED_FOR_DAILY_SUMMARY");
    return { to: [testRecipient], cc: [], testMode: true };
  }

  if (!allowRealRecipients) throw new Error("BLOCKED_REAL_RECIPIENTS_NOT_ALLOWED");
  return { to: configuredTo, cc: configuredCc, testMode: false };
}

export function readSummaryBoolean(env: Record<string, string | undefined>, key: string, fallback: boolean) {
  return readBoolean(env[key], fallback);
}

export async function deliverDailyBatchSummary(input: {
  subject: string;
  bodyText: string;
  bodyHtml: string;
  to: string[];
  cc: string[];
  env: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}): Promise<DailyBatchSummaryDeliveryResult> {
  const deliveryMode = (input.env.EMAIL_DELIVERY_MODE ?? "dry-run").trim().toLowerCase();
  if (deliveryMode !== "real") {
    return {
      status: "DRY_RUN",
      providerCalled: false,
      providerName: "dry-run",
      providerMessageId: null,
      providerHttpStatus: null,
      sentAt: null
    };
  }

  if (!readBoolean(input.env.EMAIL_REAL_SEND_ENABLED, false)) throw new Error("BLOCKED_REAL_SEND_NOT_ENABLED");
  const token = input.env.LOCAWEB_SMTP_TOKEN?.trim().replace(/^(?:"(.*)"|'(.*)')$/, "$1$2");
  if (!token) throw new Error("BLOCKED_MISSING_LOCAWEB_TOKEN");
  const from = input.env.EMAIL_FROM_ADDRESS?.trim();
  if (!from || !isEmail(from)) throw new Error("EMAIL_FROM_ADDRESS_NOT_CONFIGURED");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(Number(input.env.LOCAWEB_SMTP_TIMEOUT_MS ?? "30000"), 1000));
  try {
    const response = await (input.fetchImpl ?? fetch)(
      `${input.env.LOCAWEB_SMTP_API_BASE_URL ?? "https://api.smtplw.com.br"}/v1/messages`,
      {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "x-auth-token": token
        },
        body: JSON.stringify({
          from,
          to: input.to,
          cc: input.cc,
          bcc: [],
          subject: input.subject,
          body: input.bodyHtml,
          headers: {
            "Content-Type": "text/html; charset=UTF-8",
            "x-email-purpose": "daily-batch-summary",
            "x-text-fallback-available": input.bodyText ? "true" : "false"
          }
        }),
        signal: controller.signal
      }
    );
    if (response.status !== 201) throw new Error(`LOCAWEB_SUMMARY_SEND_FAILED_${response.status}`);
    const location = response.headers.get("location");
    return {
      status: "SENT",
      providerCalled: true,
      providerName: "locaweb",
      providerMessageId: location?.split("/").filter(Boolean).at(-1) ?? null,
      providerHttpStatus: response.status,
      sentAt: new Date()
    };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw new Error("LOCAWEB_SUMMARY_TIMEOUT");
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function renderItems(items: DailyBatchSummaryItem[], render: (item: DailyBatchSummaryItem) => string[]) {
  return items.length ? items.flatMap((item) => render(item)) : ["- Nenhum item."];
}

function itemLabel(item: DailyBatchSummaryItem) {
  return `- ${safeText(item.clientName)} | ${safeText(item.city ?? item.provider)} (${safeText(item.provider)}) | inscrição ${safeText(item.municipalRegistrationMasked)}`;
}

function renderSummaryHtml(context: {
  input: DailyBatchSummaryInput;
  options: { includeSuccess: boolean; includeErrors: boolean; includeSkipped: boolean };
  successes: DailyBatchSummaryItem[];
  errors: DailyBatchSummaryItem[];
  skipped: DailyBatchSummaryItem[];
  subject: string;
  environment: string;
  isRunning: boolean;
  pdfCount: number;
}) {
  const { input, options, successes, errors, skipped, subject, environment, isRunning, pdfCount } = context;
  const cards: Array<[string, number, string]> = [
    ["Total de clientes", input.totalItems, "#334155"],
    ["Consultados com sucesso", input.successCount, "#166534"],
    ["Com erro", input.failedCount + input.timeoutCount, "#b91c1c"],
    ["Em revisão manual", input.manualReviewCount, "#a16207"],
    ["Não consultados", input.skippedCount + input.pendingCount, "#475569"],
    ["PDFs emitidos", pdfCount, "#0369a1"]
  ];
  const section = (letter: string, title: string, body: string) => `
    <tr><td style="padding:24px 28px 0"><h2 style="margin:0;color:#1e293b;font-family:Arial,sans-serif;font-size:19px;line-height:1.4">${letter}. ${escapeHtml(title)}</h2></td></tr>
    <tr><td style="padding:12px 28px 4px">${body}</td></tr>`;

  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:#f1f5f9;color:#334155;font-family:Arial,sans-serif">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;background:#f1f5f9"><tr><td align="center" style="padding:24px 10px">
    <table role="presentation" width="760" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:760px;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px">
      <tr><td style="padding:28px;background:#0f172a;border-radius:12px 12px 0 0;color:#ffffff">
        ${input.homologation ? '<div style="margin:0 0 14px;padding:9px 12px;background:#fef3c7;color:#92400e;border-radius:6px;font-size:13px;font-weight:bold">Ambiente de homologação - teste de recebimento do resumo diário</div>' : ""}
        <div style="font-size:12px;letter-spacing:1px;text-transform:uppercase;color:#cbd5e1">Sistema Consulta Taxas</div>
        <h1 style="margin:8px 0 8px;font-size:26px;line-height:1.25;color:#ffffff">Resumo diário de consultas municipais</h1>
        <p style="margin:0;color:#e2e8f0;font-size:15px;line-height:1.6">Este é o resumo das consultas municipais executadas automaticamente hoje.</p>
      </td></tr>
      ${isRunning ? '<tr><td style="padding:14px 28px;background:#fff7ed;color:#9a3412;font-size:14px;line-height:1.5;border-bottom:1px solid #fed7aa"><strong>Visão parcial:</strong> o lote ainda está em andamento. Os números podem mudar até a conclusão.</td></tr>' : ""}
      <tr><td style="padding:22px 28px 8px">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-collapse:collapse;font-size:14px">
          ${infoRow("Ambiente", environment)}${infoRow("Data do lote", formatDate(input.scheduledFor))}${infoRow("Horário de início", formatTime(input.startedAt ?? input.scheduledFor))}${infoRow("Horário de término", input.finishedAt ? formatTime(input.finishedAt) : "Aguardando conclusão do lote")}${infoRow("Status geral", translateRunStatus(input.status))}${infoRow("Providers executados", "Aparecida de Goiânia · Goiânia")}
        </table>
      </td></tr>
      <tr><td style="padding:16px 22px 4px">${renderCards(cards)}</td></tr>
      ${options.includeSuccess ? section("A", "Consultas concluídas com sucesso", renderSuccessTable(successes)) : ""}
      ${options.includeErrors ? section("B", "Consultas com erro ou revisão manual", renderErrorTable(errors)) : ""}
      ${options.includeSkipped ? section("C", "Clientes não consultados", renderSkippedTable(skipped)) : ""}
      ${section("D", "Resumo por município", renderMunicipalityTable(input.items))}
      ${section("E", "Próximas ações recomendadas", renderActionsHtml(errors, skipped))}
      <tr><td style="padding:24px 28px;margin-top:20px;background:#f8fafc;border-top:1px solid #e2e8f0;border-radius:0 0 12px 12px;color:#64748b;font-size:12px;line-height:1.6">Este e-mail foi gerado automaticamente pelo Sistema Consulta Taxas. Em caso de erro, acesse o painel operacional para reprocessar manualmente.</td></tr>
    </table>
  </td></tr></table>
</body></html>`;
}

function renderCards(cards: Array<[string, number, string]>) {
  const rows = [cards.slice(0, 3), cards.slice(3)];
  return rows.map((row) => `<table role="presentation" width="100%" cellspacing="6" cellpadding="0" border="0"><tr>${row.map(([label, value, color]) => `<td width="33.33%" valign="top" style="padding:14px 8px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;text-align:center"><div style="font-size:27px;line-height:1.1;font-weight:bold;color:${color}">${value}</div><div style="margin-top:7px;color:#64748b;font-size:12px;line-height:1.35">${escapeHtml(label)}</div></td>`).join("")}</tr></table>`).join("");
}

function infoRow(label: string, value: string) {
  return `<tr><td style="padding:7px 10px 7px 0;color:#64748b;border-bottom:1px solid #f1f5f9;width:35%">${escapeHtml(label)}</td><td style="padding:7px 0;color:#1e293b;border-bottom:1px solid #f1f5f9;font-weight:bold">${escapeHtml(value)}</td></tr>`;
}

function renderSuccessTable(items: DailyBatchSummaryItem[]) {
  return renderTable(["Cliente", "Município", "Inscrição", "Resultado", "Débitos", "PDF", "Referência"], items.map((item) => [
    safeText(item.clientName), providerLabel(item), safeText(item.municipalRegistrationMasked), badge("Sucesso", "success"), debtMessage(item.debtsCount), item.pdfEmitted ? "Sim" : "Não", supportReference(item.consultationId)
  ]));
}

function renderErrorTable(items: DailyBatchSummaryItem[]) {
  return renderTable(["Cliente", "Município", "Inscrição", "Situação", "Motivo e ação recomendada", "Referência"], items.map((item) => {
    const error = normalizeDailyBatchError(item.errorCode);
    return [safeText(item.clientName), providerLabel(item), safeText(item.municipalRegistrationMasked), badge(translateItemStatus(item.status), item.manualReviewRequired ? "review" : "error"), `<strong style="color:#334155">${escapeHtml(error.message)}</strong><br><span style="color:#64748b">Ação: ${escapeHtml(capitalize(error.recommendedAction))}</span>${item.errorCode ? `<br><span style="font-size:10px;color:#94a3b8">Código técnico: ${escapeHtml(error.code)}</span>` : ""}`, supportReference(item.consultationId)];
  }));
}

function renderSkippedTable(items: DailyBatchSummaryItem[]) {
  return renderTable(["Cliente", "Município", "Inscrição", "Situação", "Motivo"], items.map((item) => {
    const error = normalizeDailyBatchError(item.errorCode ?? (item.status === "SKIPPED" ? "ACTIVE_CONSULTATION_EXISTS" : "BATCH_INTERRUPTED"));
    return [safeText(item.clientName), providerLabel(item), safeText(item.municipalRegistrationMasked), badge("Não consultado", "skipped"), error.message];
  }));
}

function renderMunicipalityTable(items: DailyBatchSummaryItem[]) {
  const rows = municipalitySummaries(items).map((row) => [row.city, String(row.total), String(row.success), String(row.errors), String(row.skipped), String(row.pdfs)]);
  return renderTable(["Município", "Total", "Sucesso", "Erro/revisão", "Não consultados", "PDFs"], rows);
}

function renderTable(headers: string[], rows: Array<Array<string>>) {
  if (!rows.length) return '<p style="margin:0;padding:14px;background:#f8fafc;border-radius:8px;color:#64748b;font-size:14px">Nenhum cliente nesta seção.</p>';
  return `<table role="table" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;border-collapse:collapse;font-size:12px;line-height:1.45"><thead><tr>${headers.map((header) => `<th align="left" valign="bottom" style="padding:10px 8px;background:#e2e8f0;color:#334155;border:1px solid #cbd5e1;font-size:11px">${escapeHtml(header)}</th>`).join("")}</tr></thead><tbody>${rows.map((row, index) => `<tr style="background:${index % 2 ? "#f8fafc" : "#ffffff"}">${row.map((cell) => `<td valign="top" style="padding:10px 8px;border:1px solid #e2e8f0;color:#475569;word-break:break-word">${cell.startsWith("<") ? cell : escapeHtml(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}

function badge(label: string, tone: "success" | "error" | "review" | "skipped") {
  const colors = { success: ["#dcfce7", "#166534"], error: ["#fee2e2", "#991b1b"], review: ["#fef3c7", "#92400e"], skipped: ["#e2e8f0", "#475569"] }[tone];
  return `<span style="display:inline-block;padding:4px 7px;border-radius:12px;background:${colors[0]};color:${colors[1]};font-size:10px;font-weight:bold;white-space:nowrap">${escapeHtml(label)}</span>`;
}

function renderActionsHtml(errors: DailyBatchSummaryItem[], skipped: DailyBatchSummaryItem[]) {
  const actions = recommendedActions(errors, skipped);
  return `<ul style="margin:0;padding:14px 18px 14px 34px;background:#f8fafc;border-radius:8px;color:#475569;font-size:14px;line-height:1.7">${actions.map((action) => `<li>${escapeHtml(action)}</li>`).join("")}</ul>`;
}

function renderActionsText(errors: DailyBatchSummaryItem[], skipped: DailyBatchSummaryItem[]) {
  return recommendedActions(errors, skipped).map((action) => `- ${action}`);
}

function recommendedActions(errors: DailyBatchSummaryItem[], skipped: DailyBatchSummaryItem[]) {
  const actions = [...new Set(errors.map((item) => capitalize(normalizeDailyBatchError(item.errorCode).recommendedAction)))];
  if (skipped.length) actions.push("Verificar no painel os clientes não consultados e aguardar consultas que já estejam em andamento.");
  if (!actions.length) actions.push("Nenhuma ação necessária. O lote foi concluído sem ocorrências.");
  return actions;
}

function renderMunicipalityText(items: DailyBatchSummaryItem[]) {
  return municipalitySummaries(items).map((row) => `- ${row.city}: ${row.total} cliente(s), ${row.success} sucesso, ${row.errors} erro/revisão, ${row.skipped} não consultado(s), ${row.pdfs} PDF(s).`);
}

function municipalitySummaries(items: DailyBatchSummaryItem[]) {
  return [
    { code: "aparecida", city: "Aparecida de Goiânia" },
    { code: "goiania", city: "Goiânia" }
  ].map(({ code, city }) => {
    const providerItems = items.filter((item) => item.provider.toLowerCase() === code);
    return {
      city,
      total: providerItems.length,
      success: providerItems.filter((item) => item.status === "SUCCESS").length,
      errors: providerItems.filter((item) => !["SUCCESS", "SKIPPED", "PENDING", "QUEUED", "PROCESSING"].includes(item.status)).length,
      skipped: providerItems.filter((item) => ["SKIPPED", "PENDING", "QUEUED", "PROCESSING"].includes(item.status)).length,
      pdfs: providerItems.filter((item) => item.pdfEmitted).length
    };
  });
}

function translateItemStatus(status: string) {
  return ({ SUCCESS: "Sucesso", FAILED: "Falhou", TIMEOUT: "Tempo limite excedido", MANUAL_REVIEW_REQUIRED: "Precisa de revisão manual", SKIPPED: "Não consultado", PENDING: "Aguardando consulta", QUEUED: "Aguardando consulta", PROCESSING: "Em consulta" } as Record<string, string>)[status] ?? "Situação não identificada";
}

function translateRunStatus(status: string) {
  return ({ SCHEDULED: "Agendado", RUNNING: "Em andamento", COMPLETED: "Concluído", COMPLETED_WITH_ERRORS: "Concluído com atenção necessária", FAILED: "Não concluído" } as Record<string, string>)[status] ?? "Situação não identificada";
}

function debtMessage(count: number) {
  if (count === 0) return "Não foram encontrados débitos.";
  if (count === 1) return "Foi encontrado 1 débito.";
  return `Foram encontrados ${count} débitos.`;
}

function providerLabel(item: DailyBatchSummaryItem) {
  return safeText(item.city ?? (item.provider.toLowerCase() === "aparecida" ? "Aparecida de Goiânia" : "Goiânia"));
}

function supportReference(value: string | null) {
  return value ? `<span style="font-family:monospace;font-size:10px;color:#64748b">${escapeHtml(value)}</span>` : '<span style="color:#94a3b8">—</span>';
}

function capitalize(value: string) {
  return value ? `${value.charAt(0).toUpperCase()}${value.slice(1)}.`.replace(/\.\.$/, ".") : value;
}

function escapeHtml(value: string) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}

function safeText(value: string) {
  return value.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
}

function isEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function readBoolean(value: string | undefined, fallback: boolean) {
  if (!value?.trim()) return fallback;
  return value.trim().toLowerCase() === "true";
}

function formatDate(value: Date) {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo" }).format(value);
}

function formatDateTime(value: Date) {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    dateStyle: "short",
    timeStyle: "medium"
  }).format(value);
}

function formatTime(value: Date) {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(value);
}
