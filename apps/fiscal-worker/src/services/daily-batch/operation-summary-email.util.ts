type CityCode = "APARECIDA_DE_GOIANIA" | "GOIANIA";

type CityStatsInput = {
  loaded?: number;
  eligible?: number;
  enqueued?: number;
  started?: number;
  completed?: number;
  requeued?: number;
  pendingWindow?: number;
  windowBusyRequeues?: number;
  consulted?: number;
  noDebts?: number;
  withDebts?: number;
  pdfValid?: number;
  sent?: number;
  simulatedDispatches?: number;
  blocked?: number;
  ignored?: number;
  errors?: number;
  failed?: number;
  stale?: number;
  timedOut?: number;
};

type CityErrorInput = {
  errorMessage?: string;
  reason?: string;
  code?: string;
};

type CitySummaryInput = {
  cityCode: CityCode;
  providerLabel?: string;
  status?: string | null;
  stats?: CityStatsInput | null;
  failureTypes?: Record<string, number> | null;
  errors?: Array<Record<string, unknown> | CityErrorInput> | null;
};

type DailySummaryInput = {
  date: string;
  globalStatus: string;
  executionOrder: string[];
  reportPath?: string | null;
  municipalities?: Array<CitySummaryInput | null>;
  expectedTotals?: Partial<{
    eligible: number;
    consulted: number;
    withoutDebts: number;
    withDebts: number;
    validPdf: number;
    sent: number;
    blocked: number;
    errors: number;
  }>;
};

export interface MunicipalityDailySummary {
  cityCode: string;
  cityName: string;
  status: string;
  friendlyStatus: string;
  loaded: number;
  eligible: number;
  enqueued: number;
  started: number;
  completed: number;
  requeued: number;
  pendingWindow: number;
  windowBusyRequeues: number;
  consulted: number;
  withoutDebts: number;
  withDebts: number;
  validPdf: number;
  sent: number;
  simulatedDispatches: number;
  blocked: number;
  ignored: number;
  errors: number;
  failed: number;
  stale: number;
  timedOut: number;
  errorCode?: string;
  errorMessage?: string;
}

export interface DailyEmailSummary {
  date: string;
  globalStatus: string;
  friendlyGlobalStatus: string;
  executionOrder: string[];
  municipalities: MunicipalityDailySummary[];
  totals: {
    loaded: number;
    eligible: number;
    enqueued: number;
    started: number;
    completed: number;
    requeued: number;
    pendingWindow: number;
    windowBusyRequeues: number;
    consulted: number;
    withoutDebts: number;
    withDebts: number;
    validPdf: number;
    sent: number;
    simulatedDispatches: number;
    blocked: number;
    ignored: number;
    errors: number;
    failed: number;
    stale: number;
    timedOut: number;
  };
  reportPath?: string;
  warnings: string[];
}

export function toFriendlyBatchStatus(status: string): string {
  switch ((status || "").trim()) {
    case "COMPLETED":
      return "\u2705 Concluido com sucesso";
    case "COMPLETED_WITH_FAILURES":
      return "\u26a0\ufe0f Concluido com falhas";
    case "FAILED":
      return "\u274c Falha critica";
    case "GOIANIA_FATAL_PROVIDER_ERROR":
      return "\u274c Erro critico no provider de Goiania";
    case "APARECIDA_FATAL_PROVIDER_ERROR":
      return "\u274c Erro critico no provider de Aparecida";
    case "APARECIDA_DE_GOIANIA_FATAL_PROVIDER_ERROR":
      return "\u274c Erro critico no provider de Aparecida";
    case "APARECIDA_BOOTSTRAP_HTTP_503":
      return "\u26a0\ufe0f Portal de Aparecida indisponivel";
    case "GOIANIA_PROVIDER_DNS_FAILURE":
      return "\u26a0\ufe0f Falha de DNS no provider de Goiania";
    case "GOIANIA_PROVIDER_NETWORK_UNAVAILABLE":
      return "\u26a0\ufe0f Rede indisponivel no provider de Goiania";
    case "BLOCKED":
      return "\u26d4 Bloqueado";
    case "SKIPPED":
      return "\u23ed\ufe0f Ignorado";
    default:
      return "\u26a0\ufe0f Verificar execucao";
  }
}

export function toFriendlySubjectStatus(status: string): string {
  switch ((status || "").trim()) {
    case "COMPLETED":
      return "\u2705 Sucesso";
    case "COMPLETED_WITH_FAILURES":
      return "\u26a0\ufe0f Concluido com falhas";
    case "FAILED":
      return "\u274c Falha critica";
    default:
      return "\u26a0\ufe0f Verificar execucao";
  }
}

export function buildDailyEmailSummary(input: DailySummaryInput): DailyEmailSummary {
  const ordered = ["APARECIDA_DE_GOIANIA", "GOIANIA"] as const;
  const provided = new Map(
    (input.municipalities ?? [])
      .filter((item): item is CitySummaryInput => Boolean(item?.cityCode))
      .map((item) => [item.cityCode, item])
  );

  const municipalities = ordered.map((cityCode) => {
    const city = provided.get(cityCode);
    const stats = city?.stats ?? {};
    const status = city?.status?.trim() || "SKIPPED";
    const firstError = extractFirstError(city);

    return {
      cityCode,
      cityName: city?.providerLabel?.trim() || friendlyCityName(cityCode),
      status,
      friendlyStatus: toFriendlyBatchStatus(status),
      loaded: toNumber(stats.loaded),
      eligible: toNumber(stats.eligible),
      enqueued: toNumber(stats.enqueued),
      started: toNumber(stats.started),
      completed: toNumber(stats.completed),
      requeued: toNumber(stats.requeued),
      pendingWindow: toNumber(stats.pendingWindow),
      windowBusyRequeues: toNumber(stats.windowBusyRequeues),
      consulted: toNumber(stats.consulted),
      withoutDebts: toNumber(stats.noDebts),
      withDebts: toNumber(stats.withDebts),
      validPdf: toNumber(stats.pdfValid),
      sent: toNumber(stats.sent),
      simulatedDispatches: toNumber(stats.simulatedDispatches),
      blocked: toNumber(stats.blocked),
      ignored: toNumber(stats.ignored),
      errors: toNumber(stats.errors),
      failed: toNumber(stats.failed),
      stale: toNumber(stats.stale),
      timedOut: toNumber(stats.timedOut),
      errorCode: firstError.errorCode,
      errorMessage: firstError.errorMessage
    } satisfies MunicipalityDailySummary;
  });

  const totals = municipalities.reduce(
    (acc, city) => ({
      loaded: acc.loaded + city.loaded,
      eligible: acc.eligible + city.eligible,
      enqueued: acc.enqueued + city.enqueued,
      started: acc.started + city.started,
      completed: acc.completed + city.completed,
      requeued: acc.requeued + city.requeued,
      pendingWindow: acc.pendingWindow + city.pendingWindow,
      windowBusyRequeues: acc.windowBusyRequeues + city.windowBusyRequeues,
      consulted: acc.consulted + city.consulted,
      withoutDebts: acc.withoutDebts + city.withoutDebts,
      withDebts: acc.withDebts + city.withDebts,
      validPdf: acc.validPdf + city.validPdf,
      sent: acc.sent + city.sent,
      simulatedDispatches: acc.simulatedDispatches + city.simulatedDispatches,
      blocked: acc.blocked + city.blocked,
      ignored: acc.ignored + city.ignored,
      errors: acc.errors + city.errors
      ,
      failed: acc.failed + city.failed,
      stale: acc.stale + city.stale,
      timedOut: acc.timedOut + city.timedOut
    }),
    {
      loaded: 0,
      eligible: 0,
      enqueued: 0,
      started: 0,
      completed: 0,
      requeued: 0,
      pendingWindow: 0,
      windowBusyRequeues: 0,
      consulted: 0,
      withoutDebts: 0,
      withDebts: 0,
      validPdf: 0,
      sent: 0,
      simulatedDispatches: 0,
      blocked: 0,
      ignored: 0,
      errors: 0,
      failed: 0,
      stale: 0,
      timedOut: 0
    }
  );

  const warnings = validateConsolidatedTotals(totals, input.expectedTotals);

  return {
    date: input.date,
    globalStatus: input.globalStatus,
    friendlyGlobalStatus: toFriendlyBatchStatus(input.globalStatus),
    executionOrder: (input.executionOrder?.length ? input.executionOrder : ordered.slice()).map(friendlyCityName),
    municipalities,
    totals,
    reportPath: input.reportPath ?? undefined,
    warnings
  };
}

export function buildDailySummaryEmailSubject(summary: DailyEmailSummary): string {
  return `[Operacao] Resumo diario • ${summary.date} • ${toFriendlySubjectStatus(summary.globalStatus)}`;
}

export function renderDailySummaryEmailText(summary: DailyEmailSummary): string {
  const parts = [
    "Resumo diario de operacao",
    `Data: ${summary.date}`,
    "",
    "Status geral:",
    summary.friendlyGlobalStatus,
    "",
    "Ordem de execucao:",
    summary.executionOrder.join(" -> "),
    ""
  ];

  for (const city of summary.municipalities) {
    parts.push(
      city.cityName,
      `Status: ${city.friendlyStatus}`,
      "",
      `Carregados: ${city.loaded}`,
      `Elegiveis: ${city.eligible}`,
      `Enfileirados: ${city.enqueued}`,
      `Iniciados: ${city.started}`,
      `Finalizados: ${city.completed}`,
      `Requeue operacional: ${city.requeued}`,
      `Pendentes de janela: ${city.pendingWindow}`,
      `Window busy requeues: ${city.windowBusyRequeues}`,
      `Ignorados: ${city.ignored}`,
      `Consultados: ${city.consulted}`,
      `Sem debitos: ${city.withoutDebts}`,
      `Com debitos: ${city.withDebts}`,
      `PDFs validos: ${city.validPdf}`,
      `E-mails enviados: ${city.sent}`,
      `Disparos simulados: ${city.simulatedDispatches}`,
      `Bloqueados: ${city.blocked}`,
      `Erros: ${city.errors}`,
      `Falhas: ${city.failed}`,
      `Stale: ${city.stale}`,
      `Timeouts: ${city.timedOut}`
    );

    if (city.errorCode || city.errorMessage) {
      parts.push("");
      parts.push("Detalhe tecnico:");
      if (city.errorCode) {
        parts.push(city.errorCode);
      }
      if (city.errorMessage) {
        parts.push(city.errorMessage);
      }
    }

    parts.push("");
  }

  parts.push(
    "Totais consolidados",
    `Carregados: ${summary.totals.loaded}`,
    `Elegiveis: ${summary.totals.eligible}`,
    `Enfileirados: ${summary.totals.enqueued}`,
    `Iniciados: ${summary.totals.started}`,
    `Finalizados: ${summary.totals.completed}`,
    `Requeue operacional: ${summary.totals.requeued}`,
    `Pendentes de janela: ${summary.totals.pendingWindow}`,
    `Window busy requeues: ${summary.totals.windowBusyRequeues}`,
    `Ignorados: ${summary.totals.ignored}`,
    `Consultados: ${summary.totals.consulted}`,
    `Sem debitos: ${summary.totals.withoutDebts}`,
    `Com debitos: ${summary.totals.withDebts}`,
    `PDFs validos: ${summary.totals.validPdf}`,
    `E-mails enviados: ${summary.totals.sent}`,
    `Disparos simulados: ${summary.totals.simulatedDispatches}`,
    `Bloqueados: ${summary.totals.blocked}`,
    `Erros: ${summary.totals.errors}`,
    `Falhas: ${summary.totals.failed}`,
    `Stale: ${summary.totals.stale}`,
    `Timeouts: ${summary.totals.timedOut}`
  );

  if (summary.warnings.length) {
    parts.push("");
    parts.push("Atencao: foram detectadas divergencias nos totais consolidados. Verifique o relatorio completo.");
    parts.push(...summary.warnings);
  }

  if (summary.reportPath) {
    parts.push("", "Relatorio completo:", summary.reportPath);
  }

  return parts.join("\n");
}

export function renderDailySummaryEmailHtml(summary: DailyEmailSummary): string {
  const municipalityCards = summary.municipalities.map((city) => `
    <div style="background:#ffffff;border:1px solid #d9e2ec;border-radius:12px;padding:20px;margin:0 0 16px 0;">
      <h2 style="margin:0 0 8px 0;font-size:20px;color:#102a43;">${escapeHtml(city.cityName)}</h2>
      <p style="margin:0 0 16px 0;font-size:15px;"><strong>Status:</strong> ${escapeHtml(city.friendlyStatus)}</p>
      <table cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;font-size:14px;">
        ${metricRow("Carregados", city.loaded)}
        ${metricRow("Elegiveis", city.eligible)}
        ${metricRow("Enfileirados", city.enqueued)}
        ${metricRow("Iniciados", city.started)}
        ${metricRow("Finalizados", city.completed)}
        ${metricRow("Requeue operacional", city.requeued)}
        ${metricRow("Pendentes de janela", city.pendingWindow)}
        ${metricRow("Window busy requeues", city.windowBusyRequeues)}
        ${metricRow("Ignorados", city.ignored)}
        ${metricRow("Consultados", city.consulted)}
        ${metricRow("Sem debitos", city.withoutDebts)}
        ${metricRow("Com debitos", city.withDebts)}
        ${metricRow("PDFs validos", city.validPdf)}
        ${metricRow("E-mails enviados", city.sent)}
        ${metricRow("Disparos simulados", city.simulatedDispatches)}
        ${metricRow("Bloqueados", city.blocked)}
        ${metricRow("Erros", city.errors)}
        ${metricRow("Falhas", city.failed)}
        ${metricRow("Stale", city.stale)}
        ${metricRow("Timeouts", city.timedOut)}
      </table>
      ${city.errorCode || city.errorMessage ? `
        <div style="margin-top:16px;background:#fff5f5;border:1px solid #f5c2c7;border-radius:10px;padding:12px 14px;color:#7a1c1c;">
          <p style="margin:0 0 6px 0;font-weight:700;">Detalhes tecnicos</p>
          ${city.errorCode ? `<p style="margin:0 0 4px 0;"><strong>Codigo:</strong> ${escapeHtml(city.errorCode)}</p>` : ""}
          ${city.errorMessage ? `<p style="margin:0;"><strong>Mensagem:</strong> ${escapeHtml(city.errorMessage)}</p>` : ""}
        </div>
      ` : ""}
    </div>
  `).join("");

  const warningBlock = summary.warnings.length
    ? `
      <div style="background:#fff8e1;border:1px solid #f2cf66;border-radius:12px;padding:16px;margin:0 0 18px 0;color:#7c5e10;">
        <p style="margin:0 0 8px 0;font-weight:700;">Atencao</p>
        <p style="margin:0 0 8px 0;">Foram detectadas divergencias nos totais consolidados. Verifique o relatorio completo.</p>
        <ul style="margin:0;padding-left:18px;">${summary.warnings.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
      </div>
    `
    : "";

  return `
    <div style="margin:0;padding:24px;background:#f4f7fb;">
      <div style="max-width:680px;margin:0 auto;background:#f4f7fb;font-family:Arial,Helvetica,sans-serif;color:#102a43;line-height:1.5;">
        <div style="background:#ffffff;border:1px solid #d9e2ec;border-radius:14px;padding:24px;margin:0 0 18px 0;">
          <h1 style="margin:0 0 12px 0;font-size:28px;color:#102a43;">Resumo diario de operacao</h1>
          <p style="margin:0 0 12px 0;font-size:15px;"><strong>Data:</strong> ${escapeHtml(summary.date)}</p>
          <p style="margin:0 0 12px 0;font-size:15px;"><strong>Status geral:</strong> ${escapeHtml(summary.friendlyGlobalStatus)}</p>
          <p style="margin:0;font-size:15px;"><strong>Ordem de execucao:</strong> ${escapeHtml(summary.executionOrder.join(" -> "))}</p>
        </div>

        ${warningBlock}

        ${municipalityCards}

        <div style="background:#ffffff;border:1px solid #d9e2ec;border-radius:12px;padding:20px;margin:0 0 18px 0;">
          <h2 style="margin:0 0 12px 0;font-size:20px;color:#102a43;">Totais consolidados</h2>
          <table cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;font-size:14px;">
            ${metricRow("Carregados", summary.totals.loaded)}
            ${metricRow("Elegiveis", summary.totals.eligible)}
            ${metricRow("Enfileirados", summary.totals.enqueued)}
            ${metricRow("Iniciados", summary.totals.started)}
            ${metricRow("Finalizados", summary.totals.completed)}
            ${metricRow("Requeue operacional", summary.totals.requeued)}
            ${metricRow("Pendentes de janela", summary.totals.pendingWindow)}
            ${metricRow("Window busy requeues", summary.totals.windowBusyRequeues)}
            ${metricRow("Ignorados", summary.totals.ignored)}
            ${metricRow("Consultados", summary.totals.consulted)}
            ${metricRow("Sem debitos", summary.totals.withoutDebts)}
            ${metricRow("Com debitos", summary.totals.withDebts)}
            ${metricRow("PDFs validos", summary.totals.validPdf)}
            ${metricRow("E-mails enviados", summary.totals.sent)}
            ${metricRow("Disparos simulados", summary.totals.simulatedDispatches)}
            ${metricRow("Bloqueados", summary.totals.blocked)}
            ${metricRow("Erros", summary.totals.errors)}
            ${metricRow("Falhas", summary.totals.failed)}
            ${metricRow("Stale", summary.totals.stale)}
            ${metricRow("Timeouts", summary.totals.timedOut)}
          </table>
        </div>

        ${summary.reportPath ? `
          <div style="background:#ffffff;border:1px solid #d9e2ec;border-radius:12px;padding:20px;">
            <p style="margin:0 0 8px 0;font-weight:700;">Relatorio completo</p>
            <p style="margin:0;font-family:Consolas,'Courier New',monospace;font-size:13px;color:#334e68;">${escapeHtml(summary.reportPath)}</p>
          </div>
        ` : ""}
      </div>
    </div>
  `;
}

export function buildDailySummaryEmail(input: DailySummaryInput) {
  const summary = buildDailyEmailSummary(input);
  return {
    summary,
    subject: buildDailySummaryEmailSubject(summary),
    bodyText: renderDailySummaryEmailText(summary),
    bodyHtml: renderDailySummaryEmailHtml(summary)
  };
}

function validateConsolidatedTotals(
  totals: DailyEmailSummary["totals"],
  expected?: DailySummaryInput["expectedTotals"]
) {
  if (!expected) {
    return [];
  }

  const warnings: string[] = [];
  const checks: Array<[keyof typeof totals, keyof NonNullable<DailySummaryInput["expectedTotals"]>]> = [
    ["eligible", "eligible"],
    ["consulted", "consulted"],
    ["sent", "sent"],
    ["errors", "errors"]
  ];

  for (const [actualKey, expectedKey] of checks) {
    const expectedValue = expected[expectedKey];
    if (typeof expectedValue !== "number") {
      continue;
    }
    if (totals[actualKey] !== expectedValue) {
      warnings.push(`Divergencia em ${actualKey}: consolidado=${totals[actualKey]} resumo=${expectedValue}`);
    }
  }

  return warnings;
}

function extractFirstError(city?: CitySummaryInput | null) {
  const firstFailureCode = firstCounterKey(city?.failureTypes ?? null);
  const firstError = Array.isArray(city?.errors) ? city?.errors[0] : null;
  const record = firstError && typeof firstError === "object" ? firstError as Record<string, unknown> : {};
  const status = city?.status?.trim() || "";

  return {
    errorCode: asOptionalString(record.errorCode)
      || asOptionalString(record.code)
      || asOptionalString(record.reason)
      || firstFailureCode
      || (status && !["COMPLETED", "COMPLETED_WITH_FAILURES", "SKIPPED"].includes(status) ? status : undefined),
    errorMessage:
      asOptionalString(record.errorMessage)
      || asOptionalString(record.message)
      || asOptionalString(record.error)
      || asOptionalString(record.reason)
  };
}

function firstCounterKey(input: Record<string, number> | null | undefined) {
  if (!input) {
    return undefined;
  }
  return Object.entries(input)
    .sort((left, right) => right[1] - left[1])[0]?.[0];
}

function friendlyCityName(cityCode: string) {
  switch (cityCode) {
    case "APARECIDA_DE_GOIANIA":
      return "Aparecida de Goiania";
    case "GOIANIA":
      return "Goiania";
    default:
      return cityCode;
  }
}

function metricRow(label: string, value: number) {
  return `
    <tr>
      <td style="padding:8px 0;border-bottom:1px solid #e9eef5;color:#486581;">${escapeHtml(label)}</td>
      <td align="right" style="padding:8px 0;border-bottom:1px solid #e9eef5;font-weight:700;color:#102a43;">${value}</td>
    </tr>
  `;
}

function asOptionalString(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function toNumber(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
